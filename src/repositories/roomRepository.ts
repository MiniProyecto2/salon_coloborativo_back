import { db } from '../config/firebase.js';
import { HttpError } from '../errors/HttpError.js';

export const rooms = db.collection('rooms');

export const listarSalas = async (uid: string) => {
  const snapshot = await rooms.where('ownerUid', '==', uid).get();
  return snapshot.docs.map(doc => doc.data()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
};

export const crearSala = async (ownerUid: string, input: {
  nombre: string; materia: string; descripcion: string; publica: boolean;
}) => {
  const ref = rooms.doc();
  const room = { ...input, id: ref.id, ownerUid, createdAt: new Date().toISOString() };
  await db.runTransaction(async tx => {
    const profile = await tx.get(db.collection('users').doc(ownerUid));
    if (!profile.exists || profile.get('deleting')) throw new HttpError(404, 'Perfil no encontrado');
    tx.create(ref, room);
  });
  return room;
};

export const idSalaValido = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9]{20}$/.test(id);

export function salaParaUsuario(room: FirebaseFirestore.DocumentSnapshot, uid: string) {
  const data = room.data();
  if (!data) throw new HttpError(404, 'Sala no encontrada');
  const anfitrion = data.ownerUid === uid;
  if (!anfitrion && data.publica !== true) throw new HttpError(403, 'La sala es privada');
  return {
    id: room.id,
    nombre: data.nombre as string,
    materia: data.materia as string,
    descripcion: data.descripcion as string,
    publica: data.publica as boolean,
    createdAt: data.createdAt as string,
    anfitrion,
  };
}

export const consultarSala = async (uid: string, id: string) => {
  if (!idSalaValido(id)) throw new HttpError(404, 'Sala no encontrada');
  return salaParaUsuario(await rooms.doc(id).get(), uid);
};

export const modificarSala = async (uid: string, id: string, nombre?: string) => {
  if (!/^[A-Za-z0-9]{20}$/.test(id)) throw new HttpError(404, 'Sala no encontrada');
  const ref = rooms.doc(id);
  await db.runTransaction(async tx => {
    const room = await tx.get(ref);
    if (!room.exists) throw new HttpError(404, 'Sala no encontrada');
    if (room.get('ownerUid') !== uid) throw new HttpError(403, 'Solo el anfitrión puede hacer cambios');
    if (nombre === undefined) tx.delete(ref);
    else tx.update(ref, { nombre });
  });
};
