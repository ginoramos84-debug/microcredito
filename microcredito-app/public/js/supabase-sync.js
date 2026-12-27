// public/js/supabase-sync.js
// Requer @supabase/supabase-js carregado antes (ex.: via <script> no index.html ou bundle Capacitor)

const STORAGE_KEYS = {
  SESSION: 'mc_sb_session_v1',
  DEVICE_ID: 'mc_device_id_v1',
  ROLE_VIEW: 'mc_role_view_v1',
  LAST_SYNC: 'mc_last_sync_v1',
  CACHE: 'mc_offline_cache_v1',
  QUEUE: 'mc_sync_queue_v1'
};

const MAX_OFFLINE_GRACE_DAYS = 7;

function generateUUID() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJSON(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

export class SupabaseSyncManager {
  /**
   * @param {{ supabaseUrl: string, supabaseAnonKey: string, supabaseClient?: any }} config
   */
  constructor(config) {
    this.supabaseUrl = config.supabaseUrl;
    this.supabaseAnonKey = config.supabaseAnonKey;
    this.client = config.supabaseClient || null;
    this.syncing = false;
  }

  async init() {
    if (!this.client) {
      const sbGlobal = typeof window !== 'undefined' ? window.supabase : null;
      if (!sbGlobal || typeof sbGlobal.createClient !== 'function') {
        throw new Error('Supabase JS SDK não encontrado. Carregue @supabase/supabase-js antes.');
      }
      this.client = sbGlobal.createClient(this.supabaseUrl, this.supabaseAnonKey, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: false
        }
      });
    }

    this.getOrCreateDeviceId();

    this.client.auth.onAuthStateChange((_event, session) => {
      if (session) {
        this._persistSessionCache(session);
      }
    });

    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        this.syncAll().catch((err) => console.warn('Auto-sync falhou:', err.message));
      });
    }

    return this.getSessionState();
  }

  getOrCreateDeviceId() {
    let deviceId = localStorage.getItem(STORAGE_KEYS.DEVICE_ID);
    if (!deviceId) {
      deviceId = `android-${generateUUID()}`;
      localStorage.setItem(STORAGE_KEYS.DEVICE_ID, deviceId);
    }
    return deviceId;
  }

  getDeviceName() {
    if (typeof navigator === 'undefined') return 'Dispositivo Android';
    return navigator.userAgent.slice(0, 80) || 'Dispositivo Android';
  }

  getRoleView() {
    const saved = localStorage.getItem(STORAGE_KEYS.ROLE_VIEW);
    return saved === 'dono' ? 'dono' : 'operador';
  }

  setRoleView(roleView) {
    const normalized = roleView === 'dono' ? 'dono' : 'operador';
    localStorage.setItem(STORAGE_KEYS.ROLE_VIEW, normalized);
    return normalized;
  }

  _persistSessionCache(session) {
    const payload = {
      user_id: session.user.id,
      email: session.user.email,
      cached_at: new Date().toISOString(),
      expires_at: session.expires_at || null
    };
    writeJSON(STORAGE_KEYS.SESSION, payload);
  }

  async getSessionState() {
    const cached = readJSON(STORAGE_KEYS.SESSION, null);
    let onlineSession = null;

    if (navigator.onLine) {
      try {
        const { data } = await this.client.auth.getSession();
        onlineSession = data?.session || null;
        if (onlineSession) this._persistSessionCache(onlineSession);
      } catch {
        onlineSession = null;
      }
    }

    if (onlineSession) {
      return {
        authenticated: true,
        mode: 'online',
        userId: onlineSession.user.id,
        email: onlineSession.user.email,
        roleView: this.getRoleView()
      };
    }

    if (cached?.user_id && cached?.cached_at) {
      const ageDays = (Date.now() - new Date(cached.cached_at).getTime()) / (1000 * 60 * 60 * 24);
      if (ageDays <= MAX_OFFLINE_GRACE_DAYS) {
        return {
          authenticated: true,
          mode: 'offline_cache',
          userId: cached.user_id,
          email: cached.email,
          roleView: this.getRoleView(),
          graceDaysRemaining: Math.max(0, (MAX_OFFLINE_GRACE_DAYS - ageDays).toFixed(1))
        };
      }
    }

    return { authenticated: false, mode: 'none', userId: null, email: null, roleView: this.getRoleView() };
  }

  /**
   * Login online obrigatório na 1.ª autenticação + registo no limite de 2 dispositivos.
   */
  async loginOnline(email, password, roleView = 'operador') {
    if (!navigator.onLine) {
      return { ok: false, error: 'Sem internet. O primeiro login exige ligação online.' };
    }

    const { data, error } = await this.client.auth.signInWithPassword({ email, password });
    if (error || !data?.session) {
      return { ok: false, error: error?.message || 'Credenciais inválidas.' };
    }

    const chosenRole = this.setRoleView(roleView);
    const deviceId = this.getOrCreateDeviceId();

    const { data: rpcData, error: rpcError } = await this.client.rpc('register_device', {
      p_device_id: deviceId,
      p_device_name: this.getDeviceName(),
      p_role_view: chosenRole
    });

    if (rpcError) {
      await this.client.auth.signOut();
      return { ok: false, error: `Falha ao validar dispositivo: ${rpcError.message}` };
    }

    if (!rpcData?.ok) {
      await this.client.auth.signOut();
      return {
        ok: false,
        code: rpcData?.code || 'DEVICE_BLOCKED',
        error: rpcData?.error || 'Dispositivo não autorizado.'
      };
    }

    this._persistSessionCache(data.session);
    await this.pullRemoteChanges().catch(() => {});

    return {
      ok: true,
      userId: data.user.id,
      email: data.user.email,
      roleView: chosenRole,
      deviceStatus: rpcData.status
    };
  }

  async logout() {
    if (navigator.onLine && this.client) {
      await this.client.auth.signOut().catch(() => {});
    }
    localStorage.removeItem(STORAGE_KEYS.SESSION);
  }

  async listDevices() {
    const { data, error } = await this.client
      .from('active_devices')
      .select('id, device_id, device_name, role_view, last_seen_at')
      .order('last_seen_at', { ascending: false });

    if (error) throw error;
    return data || [];
  }

  async removeDevice(deviceId) {
    const state = await this.getSessionState();
    if (!state.userId) throw new Error('Sessão inválida.');

    const { error } = await this.client
      .from('active_devices')
      .delete()
      .eq('user_id', state.userId)
      .eq('device_id', deviceId);

    if (error) throw error;
  }

  getCache() {
    return readJSON(STORAGE_KEYS.CACHE, {
      clientes: [],
      emprestimos: [],
      pagamentos: []
    });
  }

  _saveCache(cache) {
    writeJSON(STORAGE_KEYS.CACHE, cache);
  }

  getQueue() {
    return readJSON(STORAGE_KEYS.QUEUE, []);
  }

  _saveQueue(queue) {
    writeJSON(STORAGE_KEYS.QUEUE, queue);
  }

  async _ensureOperatorCanWrite() {
    const state = await this.getSessionState();
    if (!state.authenticated) throw new Error('Faça login antes de operar.');
    if (state.roleView === 'dono') {
      throw new Error('Modo Dono (somente leitura). Mude para Operador para registar alterações.');
    }
    return state;
  }

  async enqueueMutation(table, operation, record, idempotencyKey = null) {
    const state = await this._ensureOperatorCanWrite();
    const now = new Date().toISOString();
    const id = record.id || generateUUID();

    const normalizedRecord = {
      ...record,
      id,
      user_id: state.userId,
      updated_at: now,
      created_at: record.created_at || now
    };

    if (table === 'pagamentos') {
      normalizedRecord.idempotency_key = idempotencyKey || record.idempotency_key || `pay-${id}`;
    }

    // 1. Atualiza cache local imediatamente (offline-first)
    const cache = this.getCache();
    const list = cache[table] || [];
    const idx = list.findIndex((item) => item.id === id);

    if (operation === 'delete') {
      cache[table] = list.filter((item) => item.id !== id);
    } else if (idx >= 0) {
      list[idx] = { ...list[idx], ...normalizedRecord };
    } else {
      list.unshift(normalizedRecord);
    }
    this._saveCache(cache);

    // 2. Adiciona à fila de sincronização
    const queue = this.getQueue();
    queue.push({
      queue_id: generateUUID(),
      table,
      operation, // 'upsert' | 'insert_payment' | 'delete'
      payload: normalizedRecord,
      attempts: 0,
      created_at: now
    });
    this._saveQueue(queue);

    // 3. Tenta sincronizar se houver internet
    if (navigator.onLine) {
      this.syncAll().catch(() => {});
    }

    return normalizedRecord;
  }

  async pushQueue() {
    if (!navigator.onLine) return { pushed: 0, remaining: this.getQueue().length };

    const state = await this.getSessionState();
    if (!state.authenticated) return { pushed: 0, remaining: this.getQueue().length };

    const queue = this.getQueue();
    const remaining = [];
    let pushed = 0;

    for (const item of queue) {
      try {
        if (item.table === 'pagamentos') {
          const { error } = await this.client
            .from('pagamentos')
            .upsert(item.payload, { onConflict: 'idempotency_key', ignoreDuplicates: true });
          if (error) throw error;
        } else if (item.operation === 'delete') {
          const { error } = await this.client
            .from(item.table)
            .delete()
            .eq('id', item.payload.id)
            .eq('user_id', state.userId);
          if (error) throw error;
        } else {
          const { error } = await this.client
            .from(item.table)
            .upsert(item.payload, { onConflict: 'id' });
          if (error) throw error;
        }
        pushed += 1;
      } catch (err) {
        remaining.push({
          ...item,
          attempts: (item.attempts || 0) + 1,
          last_error: err.message
        });
      }
    }

    this._saveQueue(remaining);
    return { pushed, remaining: remaining.length };
  }

  async pullRemoteChanges() {
    if (!navigator.onLine) return this.getCache();

    const state = await this.getSessionState();
    if (!state.authenticated) return this.getCache();

    const lastSync = localStorage.getItem(STORAGE_KEYS.LAST_SYNC);
    const cache = this.getCache();

    const mergeById = (existing, incoming) => {
      const map = new Map((existing || []).map((r) => [r.id, r]));
      for (const row of incoming || []) {
        const prev = map.get(row.id);
        if (!prev || new Date(row.updated_at || row.created_at) >= new Date(prev.updated_at || prev.created_at)) {
          map.set(row.id, row);
        }
      }
      return Array.from(map.values());
    };

    for (const table of ['clientes', 'emprestimos', 'pagamentos']) {
      let query = this.client.from(table).select('*').eq('user_id', state.userId);
      if (lastSync) {
        const col = table === 'pagamentos' ? 'created_at' : 'updated_at';
        query = query.gte(col, lastSync);
      }
      const { data, error } = await query;
      if (error) throw error;
      cache[table] = mergeById(cache[table], data);
    }

    this._saveCache(cache);
    localStorage.setItem(STORAGE_KEYS.LAST_SYNC, new Date().toISOString());
    return cache;
  }

  async syncAll() {
    if (this.syncing) return { status: 'already_syncing' };
    this.syncing = true;
    try {
      const pushResult = await this.pushQueue();
      const cache = await this.pullRemoteChanges();
      return {
        status: 'ok',
        ...pushResult,
        counts: {
          clientes: cache.clientes.length,
          emprestimos: cache.emprestimos.length,
          pagamentos: cache.pagamentos.length
        }
      };
    } finally {
      this.syncing = false;
    }
  }
}