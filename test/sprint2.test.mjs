import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { io } from 'socket.io-client';

const local = /^127\.0\.0\.1:\d+$/;
const project = process.env.GCLOUD_PROJECT;
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '';
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST ?? '';
assert.ok(project?.startsWith('demo-') && local.test(authHost) && local.test(firestoreHost),
  'Esta prueba requiere ambos emuladores locales y un proyecto demo-*');

const api = 'http://127.0.0.1:3400';
const realtime = 'http://127.0.0.1:3401';
const identities = `http://${authHost}/identitytoolkit.googleapis.com/v1/accounts`;
const testKey = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
}).privateKey;

async function request(url, status, { method = 'GET', token, body } = {}) {
  const response = await fetch(url, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 204) {
    assert.equal(response.status, status);
    return;
  }
  const data = await response.json();
  assert.equal(response.status, status, `${method} ${url}: ${data.error?.message ?? data.error ?? response.status}`);
  return data;
}

const call = (path, status, options) => request(`${api}/api/v1${path}`, status, options);
const identity = (action, email) => request(`${identities}:${action}?key=emulator`, 200, {
  method: 'POST', body: { email, password: 'Sprint2-test-password', returnSecureToken: true },
});

function connect(token) {
  const socket = io(realtime, { auth: { token }, transports: ['websocket'], reconnection: false, timeout: 5000 });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(reject, new Error('Socket.IO no confirmó la sesión')), 6000);
    function finish(callback, value) {
      clearTimeout(timer);
      socket.disconnect();
      callback(value);
    }
    socket.once('session:ready', data => finish(resolve, data));
    socket.once('connect_error', error => finish(reject, error));
  });
}

test('TS-02: perfiles, propiedad de salas, borrado y Socket.IO', { timeout: 90_000 }, async t => {
  for (const [entry, port] of [['index', '3400'], ['realtime', '3401']]) {
    const child = spawn(process.execPath, [`dist/${entry}.js`], {
      stdio: 'inherit',
      env: {
        ...process.env,
        PORT: port,
        FIREBASE_PROJECT_ID: project,
        FIREBASE_CLIENT_EMAIL: `test@${project}.iam.gserviceaccount.com`,
        FIREBASE_PRIVATE_KEY: testKey,
      },
    });
    t.after(() => child.kill());
  }
  for (const url of [`${api}/api/v1/health`, `${realtime}/health`]) {
    let ready = false;
    for (let attempt = 0; attempt < 60 && !ready; attempt++) {
      ready = await fetch(url, { signal: AbortSignal.timeout(1000) }).then(res => res.ok, () => false);
      if (!ready) await delay(250);
    }
    assert.ok(ready, `Servicio no disponible: ${url}`);
  }

  const suffix = randomBytes(4).toString('hex');
  const sinSesion = await fetch(`${api}/api/v1/users/me`, { signal: AbortSignal.timeout(5000) });
  assert.equal(sinSesion.status, 401);
  assert.equal(sinSesion.headers.get('cache-control'), 'no-store');
  assert.equal(sinSesion.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(sinSesion.headers.get('x-powered-by'), null);
  const emailA = `a-${suffix}@example.com`;
  const emailB = `b-${suffix}@example.com`;
  const newEmail = `nuevo-${suffix}@example.com`;
  const username = `sprint_${suffix}`;
  const a = await identity('signUp', emailA);
  const b = await identity('signUp', emailB);
  let tokenA = a.idToken;
  const tokenB = b.idToken;
  const profile = (token, name, status = 201) => call('/users/me', status, {
    method: 'POST', token, body: { username: name, displayName: 'Estudiante de prueba' },
  });

  await call('/rooms', 401);
  await profile(tokenA, username);
  await profile(tokenB, `b_${suffix}`);
  const photoURL = 'https://example.com/avatar.jpg';
  await call('/users/me', 200, { method: 'PATCH', token: tokenA, body: { photoURL } });
  const duplicateName = await call('/users/me', 409, {
    method: 'PATCH', token: tokenB, body: { username: username.toUpperCase() },
  });
  assert.equal(duplicateName.details[0].field, 'username');
  const email = (token, value, status) => call('/users/me/email', status, {
    method: 'PATCH', token, body: { email: value },
  });
  assert.equal((await email(tokenA, emailB, 409)).details[0].field, 'email');
  assert.equal((await email(tokenA, newEmail, 200)).email, newEmail);
  tokenA = (await identity('signInWithPassword', newEmail)).idToken;
  assert.equal((await call('/users/me', 200, { token: tokenA })).email, newEmail);

  const body = { nombre: 'Sala TS-02', materia: 'Matemáticas', publica: false, ownerUid: b.localId };
  await call('/rooms', 400, { method: 'POST', token: tokenA, body: { ...body, nombre: ' ' } });
  const room = await call('/rooms', 201, { method: 'POST', token: tokenA, body });
  const other = await call('/rooms', 201, { method: 'POST', token: tokenA, body });
  assert.notEqual(room.id, other.id);
  assert.equal(room.ownerUid, a.localId);
  assert.deepEqual(await call('/rooms', 200, { token: tokenB }), []);
  const roomPath = `/rooms/${room.id}`;
  await call(roomPath, 403, { method: 'PATCH', token: tokenB, body: { nombre: 'Ajena' } });
  await call(roomPath, 403, { method: 'DELETE', token: tokenB });
  await call(roomPath, 204, { method: 'PATCH', token: tokenA, body: { nombre: 'Renombrada' } });
  const mine = await call('/rooms', 200, { token: tokenA });
  assert.equal(mine.find(item => item.id === room.id).nombre, 'Renombrada');
  await call(roomPath, 204, { method: 'DELETE', token: tokenA });

  await assert.rejects(connect(), /no autorizado/);
  await assert.rejects(connect('token-inválido'), /no autorizado/);
  assert.deepEqual(await connect(tokenA), { uid: a.localId });

  // Sprint 3: dos cuentas, otra sala y reincorporación después de desconectarse.
  const abierta = await call('/rooms', 201, { method: 'POST', token: tokenA, body: { ...body, publica: true } });
  const abiertaPath = `/rooms/${abierta.id}`;
  assert.equal((await call(abiertaPath, 200, { token: tokenB })).anfitrion, false);
  assert.equal((await call(abiertaPath, 200, { token: tokenA })).anfitrion, true);
  await call(`/rooms/${other.id}`, 403, { token: tokenB });
  await call('/rooms/inexistente', 404, { token: tokenB });

  function evento(socket, nombre, elegir = () => true) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.off(nombre, recibir);
        reject(new Error(`No se recibió ${nombre}`));
      }, 6000);
      function recibir(valor) {
        if (!elegir(valor)) return;
        clearTimeout(timer);
        socket.off(nombre, recibir);
        resolve(valor);
      }
      socket.on(nombre, recibir);
    });
  }

  async function entrar(token, id) {
    const socket = io(realtime, { auth: { token, mediosSeparados: true }, transports: ['websocket'], reconnection: false, autoConnect: false });
    t.after(() => socket.disconnect());
    const listo = evento(socket, 'session:ready');
    socket.connect();
    await listo;
    return [socket, await socket.timeout(6000).emitWithAck('room:join', id)];
  }

  const [anfitrion, inicial] = await entrar(tokenA, abierta.id);
  assert.deepEqual(inicial.pagina.mensajes, []);
  const dosPersonas = evento(anfitrion, 'room:participants', personas => personas.length === 2);
  const [invitado] = await entrar(tokenB, abierta.id);
  const participantes = await dosPersonas;
  assert.deepEqual(participantes.map(({ uid }) => uid).sort(), [a.localId, b.localId].sort());
  assert.equal(participantes.find(p => p.uid === a.localId).photoURL, photoURL);
  assert.equal(participantes.find(p => p.uid === b.localId).photoURL, null);
  const [aislado] = await entrar(tokenA, other.id);
  const estadoPizarra = socket => socket.timeout(5000).emitWithAck('pizarra:estado');
  const trazoA = [20, 40, 100, 200];
  const trazoB = [80, 30, 50, 100];
  let trazosAjenos = 0;
  aislado.on('pizarra:segmento', () => trazosAjenos++);
  const recibeB = evento(invitado, 'pizarra:segmento');
  anfitrion.emit('pizarra:segmento', [0, 0, 1000001, 0]);
  anfitrion.emit('pizarra:segmento', trazoA);
  assert.deepEqual(await recibeB, trazoA);
  const recibeA = evento(anfitrion, 'pizarra:segmento', dato => dato[0] === trazoB[0]);
  invitado.emit('pizarra:segmento', trazoB);
  assert.deepEqual(await recibeA, trazoB);
  assert.deepEqual(await estadoPizarra(aislado), { segmentos: [], llena: false });
  assert.equal(trazosAjenos, 0);
  const relojCompartido = evento(invitado, 'pomodoro:estado');
  anfitrion.emit('pomodoro:accion', 'estudio25');
  const inicioReloj = await relojCompartido;
  assert.equal(inicioReloj.pomodoro.fin - inicioReloj.ahora, 25 * 60_000);
  const pausaCompartida = evento(invitado, 'pomodoro:estado');
  invitado.emit('pomodoro:accion', 'descanso');
  anfitrion.emit('pomodoro:accion', 'pausar');
  assert.equal((await pausaCompartida).pomodoro.fin, null);
  const materiales = evento(anfitrion, 'recursos:estado');
  assert.deepEqual(await invitado.timeout(5000).emitWithAck('recursos:agregar', {
    titulo: 'Guía de prueba', url: 'https://example.com/guia.pdf',
  }), { aceptado: true });
  assert.equal((await materiales)[0].titulo, 'Guía de prueba');
  const pdfCompartido = evento(invitado, 'pizarra:pdf');
  const pdf = Buffer.from('%PDF-1.7\n%%EOF');
  assert.deepEqual(await anfitrion.timeout(5000).emitWithAck('pizarra:importar', {
    nombre: 'prueba.pdf', archivo: pdf,
  }), { aceptado: true });
  assert.deepEqual((await pdfCompartido).archivo, pdf);
  const dibujoRestringido = evento(invitado, 'moderacion:estado', estado => !estado.dibujo);
  anfitrion.emit('moderacion:accion', { accion: 'dibujo' });
  await dibujoRestringido;
  invitado.emit('pizarra:segmento', [1, 1, 2, 2]);
  assert.deepEqual((await estadoPizarra(invitado)).segmentos, [trazoA, trazoB]);
  const esperaActivada = evento(invitado, 'moderacion:estado', estado => estado.espera);
  anfitrion.emit('moderacion:accion', { accion: 'espera' });
  await esperaActivada;
  const [enEspera, respuestaEspera] = await entrar(tokenB, abierta.id);
  assert.deepEqual(respuestaEspera, { espera: true });
  const permiso = evento(enEspera, 'room:admitted');
  anfitrion.emit('moderacion:accion', { accion: 'admitir', uid: b.localId });
  await permiso;
  assert.ok((await enEspera.timeout(5000).emitWithAck('room:join', abierta.id)).pagina);
  enEspera.disconnect();
  const herramientasAisladas = await aislado.timeout(5000).emitWithAck('herramientas:estado');
  assert.equal(herramientasAisladas.pomodoro, null);
  assert.deepEqual(herramientasAisladas.recursos, []);
  const unirAV = socket => socket.timeout(5000).emitWithAck('av:join');
  const medios = (socket, estado) => socket.timeout(5000).emitWithAck('av:state', estado);
  const { iceServers } = await unirAV(anfitrion);
  assert.ok(Array.isArray(iceServers) && iceServers.length > 0);
  assert.ok(iceServers.every(({ urls }) => /^(stuns?|turns?):/.test(urls)));
  assert.deepEqual(await medios(anfitrion, { cam: true, pantalla: true, audioPantalla: true }), { aceptado: true });
  const listaAV = evento(invitado, 'av:participants', lista => lista.length === 2);
  await unirAV(invitado);
  const actualAV = await listaAV;
  assert.equal(actualAV.find(p => p.id === anfitrion.id).pantalla, true);
  assert.equal(actualAV.find(p => p.id === anfitrion.id).cam, true);
  assert.equal(actualAV.find(p => p.id === anfitrion.id).audioPantalla, true);
  assert.equal(actualAV.find(p => p.id === anfitrion.id).mediosSeparados, true);
  const micActivado = evento(anfitrion, 'av:participants', lista => lista.some(p => p.id === invitado.id && p.mic));
  await medios(invitado, { mic: true });
  await micActivado;
  const micBloqueado = evento(invitado, 'moderacion:estado', estado => estado.micros.includes(b.localId));
  anfitrion.emit('moderacion:accion', { accion: 'micro', uid: b.localId });
  await micBloqueado;
  const micSigueApagado = evento(anfitrion, 'av:participants');
  await medios(invitado, { mic: true });
  assert.equal((await micSigueApagado).find(p => p.id === invitado.id).mic, false);
  const ambas = evento(anfitrion, 'av:participants', lista => lista.length === 2 && lista.every(p => p.pantalla));
  assert.deepEqual(await medios(invitado, { pantalla: true }), { aceptado: true });
  assert.equal((await ambas).find(p => p.id === invitado.id).audioPantalla, false);
  const sigueInvitado = evento(invitado, 'av:participants', lista =>
    lista.some(p => p.id === anfitrion.id && !p.pantalla) && lista.some(p => p.id === invitado.id && p.pantalla));
  assert.deepEqual(await medios(anfitrion, { pantalla: false }), { aceptado: true });
  assert.equal((await sigueInvitado).find(p => p.id === anfitrion.id).audioPantalla, false);
  await unirAV(aislado);
  let senalesAjenas = 0;
  let senalesInvalidas = 0;
  aislado.on('av:signal', () => senalesAjenas++);
  invitado.on('av:signal', ({ candidato }) => { if (candidato && typeof candidato.candidate !== 'string') senalesInvalidas++; });
  const descripcion = { type: 'offer', sdp: 'v=0\r\n' };
  anfitrion.emit('av:signal', { destino: aislado.id, descripcion });
  anfitrion.emit('av:signal', { destino: invitado.id, candidato: { candidate: 123 } });
  const oferta = evento(invitado, 'av:signal', dato => Boolean(dato.descripcion));
  anfitrion.emit('av:signal', { destino: invitado.id, descripcion });
  assert.deepEqual(await oferta, { origen: anfitrion.id, descripcion });
  const candidatoValido = { candidate: 'candidate:1 1 UDP 1 127.0.0.1 10000 typ host', sdpMid: '0', sdpMLineIndex: 0, usernameFragment: 'ice1' };
  const candidatoRecibido = evento(invitado, 'av:signal', dato => typeof dato.candidato?.candidate === 'string');
  anfitrion.emit('av:signal', { destino: invitado.id, candidato: candidatoValido });
  assert.deepEqual(await candidatoRecibido, { origen: anfitrion.id, candidato: candidatoValido });
  let mensajesAjenos = 0;
  aislado.on('room:message', () => mensajesAjenos++);
  const enviar = (texto, id = randomUUID()) => anfitrion.timeout(6000).emitWithAck('room:send', { id, texto });
  assert.ok((await enviar('    ')).error);
  const primero = evento(invitado, 'room:message');
  const primerId = randomUUID();
  assert.equal((await enviar('Hola', primerId)).mensaje.uid, a.localId);
  assert.equal((await primero).texto, 'Hola');
  assert.equal((await enviar('Hola', primerId)).mensaje.id, primerId);
  assert.equal((await enviar('Segundo')).mensaje.texto, 'Segundo');
  const quedaAnfitrion = evento(anfitrion, 'room:participants', personas => personas.length === 1);
  invitado.disconnect();
  assert.equal((await quedaAnfitrion)[0].uid, a.localId);
  const [reconectado, recarga] = await entrar(tokenB, abierta.id);
  assert.deepEqual(recarga.pagina.mensajes.map(m => m.texto), ['Hola', 'Segundo']);
  assert.deepEqual(await estadoPizarra(reconectado), { segmentos: [trazoA, trazoB], llena: false });
  assert.equal(mensajesAjenos, 0);
  assert.equal(senalesAjenas, 0);
  assert.equal(senalesInvalidas, 0);
  assert.deepEqual(await medios(anfitrion, { pantalla: true }), { aceptado: true });
  const cambio = evento(reconectado, 'room:updated', sala => sala.nombre === 'Repaso');
  await call(abiertaPath, 204, { method: 'PATCH', token: tokenA, body: { nombre: 'Repaso' } });
  assert.equal((await cambio).nombre, 'Repaso');
  const expulsado = evento(reconectado, 'room:expelled');
  anfitrion.emit('moderacion:accion', { accion: 'expulsar', uid: b.localId });
  await expulsado;
  const [, regresoBloqueado] = await entrar(tokenB, abierta.id);
  assert.match(regresoBloqueado.error, /retiró tu acceso/);
  const cierre = evento(anfitrion, 'room:closed');
  await call(abiertaPath, 204, { method: 'DELETE', token: tokenA });
  await cierre;

  await call('/users/me', 204, { method: 'DELETE', token: tokenA });
  await call('/users/me', 401, { token: tokenA });
  await assert.rejects(connect(tokenA), /no autorizado/);
  await call('/users/me', 200, { method: 'PATCH', token: tokenB, body: { username } });
  const documents = `http://${firestoreHost}/v1/projects/${project}/databases/(default)/documents`;
  await request(`${documents}/users/${a.localId}`, 404);
  await request(`${documents}/rooms/${other.id}`, 404);
  await call('/users/me', 204, { method: 'DELETE', token: tokenB });
});
