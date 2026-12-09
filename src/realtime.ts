import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { FieldPath, Timestamp } from 'firebase-admin/firestore';
import { idSalaValido, rooms, salaParaUsuario } from './repositories/roomRepository.js';
import { obtenerPerfil } from './repositories/userRepository.js';
import { auth, db } from './config/firebase.js';
import { allowedOrigins } from './config/cors.js';

const stunPredeterminado = { urls: 'stun:stun.l.google.com:19302' };
const turnUsuario = process.env.WEBRTC_TURN_USERNAME?.trim();
const turnClave = process.env.WEBRTC_TURN_CREDENTIAL;
const urlsIce = (process.env.WEBRTC_ICE_URLS ?? '').split(',').map(url => url.trim())
  .filter(url => /^stuns?:/.test(url) || (/^turns?:/.test(url) && turnUsuario && turnClave));
const iceServers = urlsIce.length ? urlsIce.map(urls => urls.startsWith('turn')
  ? { urls, username: turnUsuario, credential: turnClave }
  : { urls }) : [stunPredeterminado];
const tieneTurn = iceServers.some(({ urls }) => /^turns?:/.test(urls));

const server = createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      status: 'ok',
      presentacionesSimultaneas: true,
      audioPantalla: true,
      ice: { stun: iceServers.some(({ urls }) => /^stuns?:/.test(urls)), turn: tieneTurn },
    }));
    return;
  }
  res.writeHead(404).end();
});

const io = new Server(server, {
  cors: { origin: allowedOrigins },
  allowRequest: (req, callback) => callback(null, !req.headers.origin || allowedOrigins.includes(req.headers.origin)),
});

io.use(async (socket, next) => {
  const token: unknown = socket.handshake.auth.token;
  if (typeof token !== 'string' || !token.trim()) return next(new Error('no autorizado'));
  try {
    const session = await auth.verifyIdToken(token, true);
    socket.data.uid = session.uid;
    socket.data.expiresAt = session.exp * 1000;
    next();
  } catch {
    next(new Error('no autorizado'));
  }
});

const PAGE_SIZE = 50;
type Cursor = { id: string; seconds: number; nanoseconds: number };
type Mensaje = { id: string; uid: string; nombre: string; texto: string; fecha: Timestamp };
type Participante = { uid: string; nombre: string; photoURL: string | null };
type Medios = { mic: boolean; cam: boolean; pantalla: boolean; audioPantalla: boolean };

function publicarMedios(canal: string) {
  const participantes = [];
  for (const id of io.sockets.adapter.rooms.get(canal) ?? []) {
    const miembro = io.sockets.sockets.get(id);
    if (miembro?.data.medios) participantes.push({
      id, ...miembro.data.persona, ...miembro.data.medios,
      mediosSeparados: miembro.handshake.auth.mediosSeparados === true,
    });
  }
  io.to(canal).emit('av:participants', participantes);
}

const serializar = ({ fecha, ...mensaje }: Mensaje) => ({
  ...mensaje,
  fecha: fecha.toDate().toISOString(),
  cursor: { id: mensaje.id, seconds: fecha.seconds, nanoseconds: fecha.nanoseconds },
});

async function historial(ref: FirebaseFirestore.CollectionReference, antes?: Cursor) {
  let query = ref.orderBy('fecha', 'desc').orderBy(FieldPath.documentId(), 'desc');
  if (antes) query = query.startAfter(new Timestamp(antes.seconds, antes.nanoseconds), antes.id);
  const snapshot = await query.limit(PAGE_SIZE + 1).get();
  return {
    mensajes: snapshot.docs.slice(0, PAGE_SIZE).reverse().map(doc => serializar(doc.data() as Mensaje)),
    hayAnteriores: snapshot.size > PAGE_SIZE,
  };
}

function presencia(canal: string) {
  const personas = new Map<string, Participante>();
  for (const id of io.sockets.adapter.rooms.get(canal) ?? []) {
    const persona = io.sockets.sockets.get(id)?.data.persona as Participante | undefined;
    if (persona) personas.set(persona.uid, persona);
  }
  io.to(canal).emit('room:participants', [...personas.values()]);
}

const confirmar = (callback: unknown): callback is (value: object) => void => typeof callback === 'function';

io.on('connection', socket => {
  const uid = socket.data.uid as string;
  let canal: string | undefined;
  let cancelar: (() => void) | undefined;
  let incorporando = false;
  let enviando = false;
  const expiration = setTimeout(() => socket.disconnect(true), Math.max(0, socket.data.expiresAt - Date.now()));

  function salir() {
    cancelar?.();
    cancelar = undefined;
    if (!canal) return;
    const anterior = canal;
    canal = undefined;
    delete socket.data.medios;
    socket.leave(anterior);
    presencia(anterior);
    publicarMedios(anterior);
  }

  socket.once('disconnect', () => {
    clearTimeout(expiration);
    salir();
  });
  socket.emit('session:ready', { uid });

  socket.on('av:join', (responder: unknown) => {
    if (!confirmar(responder) || !canal) return;
    socket.data.medios ??= { mic: false, cam: false, pantalla: false, audioPantalla: false } satisfies Medios;
    responder({ iceServers });
    publicarMedios(canal);
  });

  socket.on('av:leave', () => {
    if (!canal || !socket.data.medios) return;
    delete socket.data.medios;
    publicarMedios(canal);
  });

  socket.on('av:state', (entrada: Partial<Medios> | null, responder: unknown) => {
    if (!confirmar(responder) || !canal || !socket.data.medios) return;
    const estado = socket.data.medios as Medios;
    if (typeof entrada?.mic === 'boolean') estado.mic = entrada.mic;
    if (typeof entrada?.cam === 'boolean') estado.cam = entrada.cam;
    if (typeof entrada?.pantalla === 'boolean') estado.pantalla = entrada.pantalla;
    if (typeof entrada?.audioPantalla === 'boolean') estado.audioPantalla = entrada.audioPantalla;
    if (!estado.pantalla) estado.audioPantalla = false;
    responder({ aceptado: true });
    publicarMedios(canal);
  });

  socket.on('av:signal', (entrada: { destino?: unknown; descripcion?: unknown; candidato?: unknown } | null) => {
    if (!canal || !socket.data.medios || typeof entrada?.destino !== 'string' || entrada.destino === socket.id) return;
    const destino = io.sockets.sockets.get(entrada.destino);
    if (!destino?.rooms.has(canal) || !destino.data.medios) return;
    const descripcion = entrada.descripcion as { type?: unknown; sdp?: unknown } | null;
    if ((descripcion?.type === 'offer' || descripcion?.type === 'answer')
      && typeof descripcion.sdp === 'string' && descripcion.sdp.length <= 64_000) {
      destino.emit('av:signal', { origen: socket.id, descripcion: { type: descripcion.type, sdp: descripcion.sdp } });
      return;
    }
    const candidato = entrada.candidato as {
      candidate?: unknown; sdpMid?: unknown; sdpMLineIndex?: unknown; usernameFragment?: unknown;
    } | null;
    if (typeof candidato?.candidate === 'string' && candidato.candidate.length <= 2048) {
      destino.emit('av:signal', { origen: socket.id, candidato: {
        candidate: candidato.candidate,
        sdpMid: typeof candidato.sdpMid === 'string' ? candidato.sdpMid.slice(0, 32) : null,
        sdpMLineIndex: Number.isInteger(candidato.sdpMLineIndex) ? candidato.sdpMLineIndex : null,
        usernameFragment: typeof candidato.usernameFragment === 'string' ? candidato.usernameFragment.slice(0, 256) : null,
      } });
    }
  });

  socket.on('room:join', async (id: unknown, responder: unknown) => {
    if (!confirmar(responder) || incorporando || canal) return;
    if (!idSalaValido(id)) return responder({ error: 'No encontramos esa sala. Revisa el ID con el anfitrión.' });
    incorporando = true;
    const ref = rooms.doc(id);
    const mensajes = ref.collection('mensajes');
    const destino = 'sala:' + id;
    try {
      const [room, perfil] = await Promise.all([ref.get(), obtenerPerfil(uid)]);
      salaParaUsuario(room, uid);
      if (!perfil) return responder({ error: 'Completa tu perfil para entrar a la sala.' });
      if (!socket.connected) return;
      socket.data.persona = { uid, nombre: perfil.displayName, photoURL: perfil.photoURL ?? null } satisfies Participante;
      await socket.join(destino);
      if (!socket.connected) return;
      canal = destino;
      cancelar = ref.onSnapshot(snapshot => {
        try {
          socket.emit('room:updated', salaParaUsuario(snapshot, uid));
        } catch {
          socket.emit('room:closed');
          salir();
        }
      }, () => {
        socket.emit('room:error', 'Se interrumpió la conexión con la sala. Vuelve a conectar.');
        salir();
      });
      const pagina = await historial(mensajes).catch(() => null);
      if (!socket.connected || canal !== destino) return;
      responder({ pagina });
      presencia(destino);
    } catch (error) {
      salir();
      const status = (error as { status?: number }).status;
      const mensaje = status === 404 ? 'No encontramos esa sala. Revisa el ID con el anfitrión.'
        : status === 403 ? 'La sala es privada. Pide ayuda al anfitrión.'
        : 'No pudimos conectarte. Revisa tu conexión e inténtalo de nuevo.';
      responder({ error: mensaje });
    } finally {
      incorporando = false;
    }
  });

  socket.on('room:history', async (antes: Cursor | null, responder: unknown) => {
    if (!confirmar(responder) || !canal) return;
    const actual = canal;
    const ref = rooms.doc(actual.slice('sala:'.length));
    if (antes !== null && (!antes || !/^[a-f0-9-]{36}$/.test(antes.id)
      || !Number.isSafeInteger(antes.seconds) || !Number.isInteger(antes.nanoseconds))) {
      return responder({ error: 'No pudimos cargar el historial. Vuelve a intentarlo.' });
    }
    try {
      salaParaUsuario(await ref.get(), uid);
      const pagina = await historial(ref.collection('mensajes'), antes ?? undefined);
      if (canal === actual) responder({ pagina });
    } catch {
      responder({ error: 'No pudimos cargar el historial. Vuelve a intentarlo.' });
    }
  });

  socket.on('room:send', async (input: { id?: unknown; texto?: unknown } | null, responder: unknown) => {
    if (!confirmar(responder) || !canal || enviando) return;
    const texto = typeof input?.texto === 'string' ? input.texto.trim() : '';
    const id = input?.id;
    if (!texto || texto.length > 1000 || typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) {
      return responder({ error: 'Escribe un mensaje de hasta 1000 caracteres.' });
    }
    const actual = canal;
    const ref = rooms.doc(actual.slice('sala:'.length));
    const msg = ref.collection('mensajes').doc(id);
    const persona = socket.data.persona as Participante;
    enviando = true;
    try {
      const nuevo = await db.runTransaction(async tx => {
        salaParaUsuario(await tx.get(ref), uid);
        const anterior = await tx.get(msg);
        if (anterior.exists) {
          if (anterior.get('uid') !== uid) throw new Error('Mensaje duplicado');
          return false;
        }
        tx.create(msg, { id, uid, nombre: persona.nombre, texto, fecha: Timestamp.now() });
        return true;
      });
      const mensaje = serializar((await msg.get()).data() as Mensaje);
      if (nuevo) io.to(actual).emit('room:message', mensaje);
      responder({ mensaje });
    } catch {
      responder({ error: 'No pudimos enviar el mensaje. Revisa tu conexión e inténtalo de nuevo.' });
    } finally {
      enviando = false;
    }
  });
});
const port = Number(process.env.PORT || 3001);
server.listen(port, '0.0.0.0', () => console.log(`Socket.IO escuchando en el puerto ${port}`));
