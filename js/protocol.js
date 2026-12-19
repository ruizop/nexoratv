// Motor del Protocolo entre Plugins de nexoratv
// Implementa la especificación completa de kinotvapp/kino-plugins/docs/protocol.md (apiVersion 20–35)

const NAME_RE = /^[A-Za-z][A-Za-z0-9]{0,31}$/;
const TYPE_NAME_RE = /^[A-Z][A-Za-z0-9]{0,31}$/;
const PLACEHOLDER_HOST_RE = /^(example\.(com|org|net)|\*\.example\.(com|org|net)|.+\.(test|invalid|example))$/i;

export const PROTOCOL_LIMITS = {
  MAX_DOORS: 4,
  MAX_CALLS: 16,
  MAX_STREAMS: 8,
  MAX_SUMMARY: 120,
  MAX_PAYLOAD_BYTES: 64 * 1024,
  CALL_TIMEOUT_MS: 10_000,
  CALL_RATE_LIMIT: 30,
  CALL_RATE_WINDOW_MS: 10_000,
  STREAM_RATE_LIMIT: 8,
  STREAM_RATE_WINDOW_MS: 10_000,
  STREAM_MIN_SECONDS: 30,
  STREAM_MAX_SECONDS: 86_400,
  STREAM_DEFAULT_SECONDS: 60,
  MAX_SUBSCRIPTIONS_PER_PLUGIN: 4,
  MAX_CALL_ALL: 32,
  MAX_RESOLVERS: 3,
  STREAM_MAX_FAILURES: 3,
};

export function protocolError(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

export function byteSizeOfJson(value) {
  try {
    const str = JSON.stringify(value);
    if (str === undefined) return Infinity;
    return new TextEncoder().encode(str).length;
  } catch (_) {
    return Infinity;
  }
}

export function stripRepoRef(repo) {
  return String(repo || '').trim().split('@')[0];
}

// ---- Validación de manifiesto (provides / consumes / hosts / recommends) ----
export function validateManifest(manifest) {
  const errors = [];
  const warnings = [];

  if (!manifest || typeof manifest !== 'object') {
    return { ok: false, errors: ['Manifiesto vacío o inválido'], warnings };
  }
  if (!manifest.id || typeof manifest.id !== 'string') errors.push('Falta "id"');
  if (!manifest.name || typeof manifest.name !== 'string') errors.push('Falta "name"');

  const hosts = Array.isArray(manifest.hosts) ? manifest.hosts : [];
  for (const h of hosts) {
    if (PLACEHOLDER_HOST_RE.test(String(h))) {
      warnings.push(`hosts: "${h}" parece un host de relleno; declara solo hosts reales o usa []`);
    }
  }

  // Validar provides
  const provides = manifest.provides || manifest.enhancements?.['20']?.provides;
  if (provides && typeof provides === 'object') {
    const doors = Object.keys(provides);
    if (doors.length > PROTOCOL_LIMITS.MAX_DOORS) {
      errors.push(`provides: máximo ${PROTOCOL_LIMITS.MAX_DOORS} puertas (tiene ${doors.length})`);
    }
    for (const doorName of doors) {
      if (!NAME_RE.test(doorName)) errors.push(`door "${doorName}": nombre inválido`);
      const door = provides[doorName];
      if (!door || typeof door !== 'object') {
        errors.push(`door "${doorName}": debe ser un objeto`);
        continue;
      }
      if (door.summary && String(door.summary).length > PROTOCOL_LIMITS.MAX_SUMMARY) {
        warnings.push(`door "${doorName}": summary supera ${PROTOCOL_LIMITS.MAX_SUMMARY} caracteres`);
      }
      const calls = door.calls && typeof door.calls === 'object' ? door.calls : {};
      const streams = door.streams && typeof door.streams === 'object' ? door.streams : {};
      const types = door.types && typeof door.types === 'object' ? door.types : {};

      if (Object.keys(calls).length > PROTOCOL_LIMITS.MAX_CALLS) {
        errors.push(`door "${doorName}": máximo ${PROTOCOL_LIMITS.MAX_CALLS} calls`);
      }
      if (Object.keys(streams).length > PROTOCOL_LIMITS.MAX_STREAMS) {
        errors.push(`door "${doorName}": máximo ${PROTOCOL_LIMITS.MAX_STREAMS} streams`);
      }

      for (const tName of Object.keys(types)) {
        if (!TYPE_NAME_RE.test(tName)) {
          errors.push(`door "${doorName}": tipo "${tName}" debe empezar con mayúscula`);
        }
      }

      const callNames = new Set(Object.keys(calls));
      for (const cName of callNames) {
        if (!NAME_RE.test(cName)) errors.push(`door "${doorName}": call "${cName}" nombre inválido`);
        if (!calls[cName] || calls[cName].out === undefined) {
          errors.push(`door "${doorName}": call "${cName}" needs an "out"`);
        }
      }

      for (const sName of Object.keys(streams)) {
        if (!NAME_RE.test(sName)) errors.push(`door "${doorName}": stream "${sName}" nombre inválido`);
        if (callNames.has(sName)) {
          errors.push(`door "${doorName}": "${sName}" no puede ser call y stream a la vez`);
        }
        const sDef = streams[sName];
        if (!sDef || sDef.out === undefined) {
          errors.push(`door "${doorName}": stream "${sName}" needs an "out"`);
        }
        if (sDef?.everySeconds !== undefined) {
          const sec = Number(sDef.everySeconds);
          if (!Number.isFinite(sec) || sec < PROTOCOL_LIMITS.STREAM_MIN_SECONDS || sec > PROTOCOL_LIMITS.STREAM_MAX_SECONDS) {
            warnings.push(`door "${doorName}": stream "${sName}" everySeconds se ajustará a 30..86400`);
          }
        }
      }
    }
  }

  // Validar consumes
  const consumes = manifest.consumes || manifest.enhancements?.['20']?.consumes;
  const recommends = new Set((manifest.recommends || []).map(stripRepoRef));
  if (consumes && typeof consumes === 'object') {
    for (const [alias, spec] of Object.entries(consumes)) {
      if (!NAME_RE.test(alias)) errors.push(`consumes "${alias}": alias inválido`);
      if (!spec || typeof spec !== 'object') {
        errors.push(`consumes "${alias}": debe ser un objeto`);
        continue;
      }
      const modeCount = [spec.repo, spec.author, spec.role].filter(Boolean).length;
      if (modeCount !== 1) {
        errors.push(`consumes "${alias}": debe definir exactamente uno de repo, author o role`);
      }
      if (spec.repo && !recommends.has(stripRepoRef(spec.repo))) {
        warnings.push(`consumes "${alias}": "${spec.repo}" no está en recommends`);
      }
      if (spec.role && spec.role !== 'resolver') {
        errors.push(`consumes "${alias}": rol no soportado "${spec.role}"`);
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

// ---- Validación de tipos (strict para in, relaxed con strip de campos extra para out) ----
export function validateType(value, schema, doorTypes = {}, { strict = true, depth = 0 } = {}) {
  if (depth > 16) return { ok: false, reason: 'profundidad máxima superada' };

  if (schema === undefined || schema === null) {
    return { ok: true, value };
  }

  if (typeof schema === 'string') {
    if (schema.endsWith('?')) {
      if (value === undefined || value === null) return { ok: true, value: value ?? null };
      return validateType(value, schema.slice(0, -1), doorTypes, { strict, depth: depth + 1 });
    }
    if (schema.endsWith('[]')) {
      if (!Array.isArray(value)) return { ok: false, reason: `se esperaba array (${schema})` };
      const inner = schema.slice(0, -2);
      const outArr = [];
      for (const item of value) {
        const res = validateType(item, inner, doorTypes, { strict, depth: depth + 1 });
        if (!res.ok) return res;
        outArr.push(res.value);
      }
      return { ok: true, value: outArr };
    }
    if (schema === 'string') {
      return typeof value === 'string' ? { ok: true, value } : { ok: false, reason: 'se esperaba string' };
    }
    if (schema === 'number') {
      return typeof value === 'number' && Number.isFinite(value) ? { ok: true, value } : { ok: false, reason: 'se esperaba number' };
    }
    if (schema === 'boolean') {
      return typeof value === 'boolean' ? { ok: true, value } : { ok: false, reason: 'se esperaba boolean' };
    }
    if (schema === 'any' || schema === 'json') {
      return { ok: true, value };
    }
    if (doorTypes && Object.prototype.hasOwnProperty.call(doorTypes, schema)) {
      return validateType(value, doorTypes[schema], doorTypes, { strict, depth: depth + 1 });
    }
    return { ok: false, reason: `tipo desconocido "${schema}"` };
  }

  if (typeof schema === 'object' && !Array.isArray(schema)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { ok: false, reason: 'se esperaba objeto' };
    }
    const result = {};
    const declaredKeys = new Set(Object.keys(schema));

    if (strict) {
      for (const key of Object.keys(value)) {
        if (!declaredKeys.has(key)) {
          return { ok: false, reason: `campo no declarado "${key}"` };
        }
      }
    }

    for (const [key, fieldSchema] of Object.entries(schema)) {
      const isOptional = typeof fieldSchema === 'string' && fieldSchema.endsWith('?');
      const hasVal = value[key] !== undefined && value[key] !== null;
      if (!hasVal) {
        if (isOptional) continue;
        return { ok: false, reason: `falta campo obligatorio "${key}"` };
      }
      const res = validateType(value[key], fieldSchema, doorTypes, { strict, depth: depth + 1 });
      if (!res.ok) return { ok: false, reason: `${key}: ${res.reason}` };
      result[key] = res.value;
    }
    return { ok: true, value: result };
  }

  return { ok: false, reason: 'esquema inválido' };
}

// ---- Intermediario del Protocolo (ProtocolBroker) ----
export class ProtocolBroker {
  constructor({ onLog } = {}) {
    this.plugins = new Map(); // id -> record
    this.callWindows = new Map(); // callerId|providerId|door -> timestamps[]
    this.streamWindows = new Map(); // providerId|door -> timestamps[]
    this.subscriptions = new Map(); // subKey -> { timer, cursor, failures, active }
    this.onLog = onLog || (() => {});
    this.eventLog = [];
  }

  recordEvent(entry) {
    const item = { at: new Date().toISOString(), ...entry };
    this.eventLog.unshift(item);
    if (this.eventLog.length > 80) this.eventLog.pop();
    this.onLog(item);
  }

  register(pluginRecord) {
    const validation = validateManifest(pluginRecord.manifest);
    const provides = pluginRecord.manifest.provides || pluginRecord.manifest.enhancements?.['20']?.provides || {};
    const consumes = pluginRecord.manifest.consumes || pluginRecord.manifest.enhancements?.['20']?.consumes || {};
    const entry = {
      ...pluginRecord,
      repo: stripRepoRef(pluginRecord.repo || pluginRecord.manifest.repo || pluginRecord.manifest.id),
      enabled: pluginRecord.enabled !== false,
      needsSetup: Boolean(pluginRecord.needsSetup),
      adult: Boolean(pluginRecord.adult || (pluginRecord.manifest.categories || []).includes('adult')),
      provides,
      consumes,
      validation,
      secrets: Array.isArray(pluginRecord.secrets) ? pluginRecord.secrets : [],
    };
    this.plugins.set(entry.manifest.id, entry);
    return entry;
  }

  unregister(pluginId) {
    this.stopSubscriptionsFor(pluginId);
    this.plugins.delete(pluginId);
  }

  setEnabled(pluginId, enabled) {
    const p = this.plugins.get(pluginId);
    if (!p) return;
    p.enabled = Boolean(enabled);
    if (!p.enabled) this.stopSubscriptionsFor(pluginId);
  }

  setNeedsSetup(pluginId, needsSetup) {
    const p = this.plugins.get(pluginId);
    if (p) p.needsSetup = Boolean(needsSetup);
  }

  getInstalledMap() {
    const map = {};
    for (const p of this.plugins.values()) {
      if (p.repo) map[p.repo] = true;
    }
    return map;
  }

  listPlugins() {
    return [...this.plugins.values()];
  }

  findByRepo(repo) {
    const clean = stripRepoRef(repo).toLowerCase();
    for (const p of this.plugins.values()) {
      if (p.repo.toLowerCase() === clean) return p;
    }
    return null;
  }

  findByAuthorAndDoor(author, doorName) {
    const prefix = String(author || '').toLowerCase() + '/';
    return [...this.plugins.values()]
      .filter((p) => p.repo.toLowerCase().startsWith(prefix) && p.provides && p.provides[doorName])
      .sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
  }

  findResolvers() {
    return [...this.plugins.values()]
      .filter((p) => p.enabled && !p.needsSetup && p.provides?.resolver?.calls?.resolve)
      .sort((a, b) => a.manifest.name.localeCompare(b.manifest.name))
      .slice(0, PROTOCOL_LIMITS.MAX_RESOLVERS);
  }

  checkRateLimit(map, key, limit, windowMs) {
    const now = Date.now();
    const list = (map.get(key) || []).filter((ts) => now - ts < windowMs);
    if (list.length >= limit) {
      map.set(key, list);
      return false;
    }
    list.push(now);
    map.set(key, list);
    return true;
  }

  containsSealedSecret(payload, secrets) {
    if (!secrets || !secrets.length) return false;
    const raw = JSON.stringify(payload);
    return secrets.some((s) => s && s.length >= 4 && raw.includes(s));
  }

  async invokeProviderCall(caller, provider, doorName, callName, arg) {
    if (!provider || !provider.enabled || provider.needsSetup) {
      throw protocolError('provider_missing', 'El proveedor no está instalado, está apagado o le falta configurarse.');
    }
    if (caller && provider.manifest.id === caller.manifest.id) {
      throw protocolError('not_declared', 'Un plugin no puede llamarse a sí mismo.');
    }
    if (caller && provider.adult && !caller.adult) {
      throw protocolError('provider_missing', 'Un plugin estándar no puede llamar a un proveedor 18+.');
    }

    const door = provider.provides?.[doorName];
    const callDef = door?.calls?.[callName];
    if (!door || !callDef) {
      throw protocolError('not_declared', `La puerta "${doorName}.${callName}" no existe en ${provider.manifest.name}.`);
    }
    if (callDef.out === 'stream') {
      throw protocolError('not_declared', 'Las llamadas con out: "stream" no se invocan vía plugins.call.');
    }

    // Límite de ritmo: 30 llamadas / 10 s por puerta
    const rateKey = `${caller ? caller.manifest.id : '__host__'}|${provider.manifest.id}|${doorName}`;
    if (!this.checkRateLimit(this.callWindows, rateKey, PROTOCOL_LIMITS.CALL_RATE_LIMIT, PROTOCOL_LIMITS.CALL_RATE_WINDOW_MS)) {
      throw protocolError('rate_limited', 'Demasiadas llamadas seguidas a esta puerta (máx. 30 cada 10 s).');
    }

    // Validar entrada (estricto + <= 64 KB)
    const inputArg = arg === undefined ? {} : arg;
    if (byteSizeOfJson(inputArg) > PROTOCOL_LIMITS.MAX_PAYLOAD_BYTES) {
      throw protocolError('bad_input', 'El argumento supera el límite de 64 KB.');
    }
    let validatedArg = inputArg;
    if (callDef.in !== undefined) {
      const inCheck = validateType(inputArg, callDef.in, door.types, { strict: true });
      if (!inCheck.ok) {
        throw protocolError('bad_input', `Argumento inválido: ${inCheck.reason}`);
      }
      validatedArg = inCheck.value;
    }

    const exportName = `proto_${doorName}_${callName}`;
    const fn = provider.exports?.[exportName];
    if (typeof fn !== 'function') {
      throw protocolError('provider_failed', `Falta la exportación ${exportName} en ${provider.manifest.name}.`);
    }

    const ctx = {
      caller: caller
        ? { id: caller.manifest.id, repo: caller.repo, name: caller.manifest.name, adult: caller.adult }
        : { id: 'nexoratv-host', repo: 'ruizop/nexoratv', name: 'nexoratv', adult: false },
    };

    let rawResult;
    let timeoutId = null;
    try {
      rawResult = await Promise.race([
        Promise.resolve().then(() => fn(validatedArg, ctx)),
        new Promise((_, reject) => {
          timeoutId = setTimeout(
            () => reject(protocolError('timeout', 'El proveedor tardó más de 10 s.')),
            PROTOCOL_LIMITS.CALL_TIMEOUT_MS
          );
        }),
      ]);
    } catch (err) {
      if (err && err.code === 'timeout') throw err;
      throw protocolError('provider_failed', `${provider.manifest.name} falló al responder.`);
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }

    if (byteSizeOfJson(rawResult) > PROTOCOL_LIMITS.MAX_PAYLOAD_BYTES) {
      throw protocolError('bad_output', 'La respuesta supera el límite de 64 KB.');
    }
    if (this.containsSealedSecret(rawResult, provider.secrets)) {
      throw protocolError('bad_output', 'Respuesta rechazada por contener un secreto sellado.');
    }

    const outCheck = validateType(rawResult, callDef.out, door.types, { strict: false });
    if (!outCheck.ok) {
      throw protocolError('bad_output', `Salida inválida del proveedor: ${outCheck.reason}`);
    }

    this.recordEvent({
      kind: 'call',
      caller: ctx.caller.id,
      provider: provider.manifest.id,
      door: `${doorName}.${callName}`,
      ok: true,
    });

    return outCheck.value;
  }

  // Llamada desde un consumidor (cumple consumes)
  async callAs(callerId, alias, callName, arg) {
    const caller = this.plugins.get(callerId);
    if (!caller) throw protocolError('not_declared', 'Consumidor no registrado.');

    const spec = caller.consumes?.[alias];
    if (!spec || !Array.isArray(spec.calls) || !spec.calls.includes(callName)) {
      throw protocolError('not_declared', `La llamada "${alias}.${callName}" no está declarada en consumes.`);
    }

    if (spec.author) {
      throw protocolError('bad_input', 'Usa kino.plugins.callAll() para entradas consumes con "author".');
    }

    if (spec.role === 'resolver') {
      if (callName !== 'resolve') throw protocolError('not_declared', 'El rol resolver solo permite "resolve".');
      return this.callResolverRole(caller, arg);
    }

    const provider = this.findByRepo(spec.repo);
    return this.invokeProviderCall(caller, provider, spec.door, callName, arg);
  }

  // Llamada directa del Host (nexoratv) hacia una puerta de cualquier proveedor activo
  async hostCall(providerIdOrRepo, doorName, callName, arg) {
    const provider = this.plugins.get(providerIdOrRepo) || this.findByRepo(providerIdOrRepo);
    return this.invokeProviderCall(null, provider, doorName, callName, arg);
  }

  // role: "resolver" (hasta 3 resolutores por orden de nombre; devuelve primero con streams)
  async callResolverRole(caller, arg) {
    const resolvers = this.findResolvers().filter((p) => !caller || p.manifest.id !== caller.manifest.id);
    if (!resolvers.length) {
      throw protocolError('provider_missing', 'No hay ningún plugin resolutor de video instalado.');
    }
    let lastValid = { streams: [] };
    for (const resolver of resolvers) {
      try {
        const res = await this.invokeProviderCall(caller, resolver, 'resolver', 'resolve', arg);
        if (res && Array.isArray(res.streams) && res.streams.length > 0) {
          return res;
        }
        lastValid = res || lastValid;
      } catch (_) {
        // Prueba siguiente resolutor
      }
    }
    return lastValid;
  }

  // callAll para consumes con "author" (apiVersion 31, máx 32 proveedores)
  async callAllAs(callerId, alias, callName, arg, { only } = {}) {
    const caller = this.plugins.get(callerId);
    if (!caller) throw protocolError('not_declared', 'Consumidor no registrado.');
    const spec = caller.consumes?.[alias];
    if (!spec || !spec.author || !Array.isArray(spec.calls) || !spec.calls.includes(callName)) {
      throw protocolError('not_declared', `callAll "${alias}.${callName}" no está declarado con author.`);
    }

    const onlySet = Array.isArray(only) ? new Set(only.map((r) => stripRepoRef(r).toLowerCase())) : null;
    const targets = this.findByAuthorAndDoor(spec.author, spec.door)
      .filter((p) => p.manifest.id !== caller.manifest.id)
      .filter((p) => !onlySet || onlySet.has(p.repo.toLowerCase()))
      .slice(0, PROTOCOL_LIMITS.MAX_CALL_ALL);

    return Promise.all(
      targets.map(async (p) => {
        try {
          const value = await this.invokeProviderCall(caller, p, spec.door, callName, arg);
          return { repo: p.repo, id: p.manifest.id, name: p.manifest.name, ok: true, value };
        } catch (err) {
          return { repo: p.repo, id: p.manifest.id, name: p.manifest.name, ok: false, code: err.code || 'provider_failed' };
        }
      })
    );
  }

  providersAs(callerId, alias) {
    const caller = this.plugins.get(callerId);
    const spec = caller?.consumes?.[alias];
    if (!spec || !spec.author) return [];
    return this.findByAuthorAndDoor(spec.author, spec.door).map((p) => ({
      repo: p.repo,
      id: p.manifest.id,
      name: p.manifest.name,
      version: p.manifest.version || '1.0.0',
    }));
  }

  // ---- Flujos en vivo (streams) ----
  subscribeStream({ subscriberId = '__host__', providerIdOrRepo, doorName, streamName, onItems, onError }) {
    const provider = this.plugins.get(providerIdOrRepo) || this.findByRepo(providerIdOrRepo);
    const door = provider?.provides?.[doorName];
    const streamDef = door?.streams?.[streamName];
    if (!provider || !provider.enabled || !streamDef) {
      onError && onError(protocolError('provider_missing', 'Flujo no disponible.'));
      return () => {};
    }

    // Máximo 4 suscripciones activas por plugin
    let activeForSub = 0;
    for (const [k, s] of this.subscriptions.entries()) {
      if (k.startsWith(subscriberId + '|') && s.active) activeForSub++;
    }
    if (activeForSub >= PROTOCOL_LIMITS.MAX_SUBSCRIPTIONS_PER_PLUGIN) {
      onError && onError(protocolError('rate_limited', 'Máximo 4 flujos activos por plugin.'));
      return () => {};
    }

    const subKey = `${subscriberId}|${provider.manifest.id}|${doorName}|${streamName}`;
    this.unsubscribeKey(subKey);

    const rawSec = Number(streamDef.everySeconds || PROTOCOL_LIMITS.STREAM_DEFAULT_SECONDS);
    const intervalMs =
      Math.max(PROTOCOL_LIMITS.STREAM_MIN_SECONDS, Math.min(PROTOCOL_LIMITS.STREAM_MAX_SECONDS, rawSec)) * 1000;

    const subState = { active: true, cursor: null, failures: 0, timer: null };
    this.subscriptions.set(subKey, subState);

    const poll = async () => {
      if (!subState.active || document.hidden || !provider.enabled) return;
      const rateKey = `${provider.manifest.id}|${doorName}`;
      if (!this.checkRateLimit(this.streamWindows, rateKey, PROTOCOL_LIMITS.STREAM_RATE_LIMIT, PROTOCOL_LIMITS.STREAM_RATE_WINDOW_MS)) {
        return;
      }

      const fn = provider.exports?.[`proto_${doorName}_${streamName}`];
      if (typeof fn !== 'function') {
        subState.failures++;
        if (subState.failures >= PROTOCOL_LIMITS.STREAM_MAX_FAILURES) this.unsubscribeKey(subKey);
        return;
      }

      try {
        const res = await fn(subState.cursor, {
          caller: { id: subscriberId, repo: 'ruizop/nexoratv', name: 'nexoratv', adult: false },
        });
        if (!res || !Array.isArray(res.items) || byteSizeOfJson(res) > PROTOCOL_LIMITS.MAX_PAYLOAD_BYTES) {
          throw protocolError('bad_output', 'Respuesta de flujo inválida');
        }
        const validItems = [];
        for (const item of res.items) {
          const check = validateType(item, streamDef.out, door.types, { strict: false });
          if (check.ok) validItems.push(check.value);
        }
        subState.cursor = res.cursor ?? subState.cursor;
        subState.failures = 0;
        if (validItems.length) {
          this.recordEvent({ kind: 'stream', provider: provider.manifest.id, door: `${doorName}.${streamName}`, count: validItems.length });
          onItems && onItems(validItems);
        }
      } catch (err) {
        subState.failures++;
        if (subState.failures >= PROTOCOL_LIMITS.STREAM_MAX_FAILURES) {
          this.unsubscribeKey(subKey);
          onError && onError(err);
        }
      }
    };

    poll();
    subState.timer = setInterval(poll, intervalMs);
    return () => this.unsubscribeKey(subKey);
  }

  unsubscribeKey(subKey) {
    const sub = this.subscriptions.get(subKey);
    if (!sub) return;
    sub.active = false;
    if (sub.timer) clearInterval(sub.timer);
    this.subscriptions.delete(subKey);
  }

  stopSubscriptionsFor(pluginId) {
    for (const key of [...this.subscriptions.keys()]) {
      if (key.startsWith(pluginId + '|') || key.includes('|' + pluginId + '|')) {
        this.unsubscribeKey(key);
      }
    }
  }
}
