# Backend API - Salón de Estudio Colaborativo

Servidor backend de la aplicación web **Salón de Estudio Colaborativo en Tiempo Real** (Equipo 5 - Universidad del Valle). Expone una API REST autenticada con Firebase y guarda los datos en Firestore.

## Videollamada y presentación

El frontend se conecta al servicio Socket.IO mediante `VITE_REALTIME_URL` con el ID token de Firebase. Tras `room:join`, el cliente puede integrarse a la sesión WebRTC. Las pistas de cámara, micrófono y pantalla se transmiten por WebRTC entre navegadores.

### Sesión, presencia y chat

| Evento | Dirección | Contenido |
| --- | --- | --- |
| `session:ready` | Servidor a cliente | Confirma la autenticación con `{ uid }`. Al vencer el token el servidor cierra la conexión. |
| `room:join` | Cliente a servidor | Recibe el ID de sala y devuelve `{ pagina }` o `{ error }`. Valida el acceso y el perfil. Si el historial inicial falla, devuelve `pagina: null`. |
| `room:participants` | Servidor a sala | Publica la presencia con `uid`, `nombre` y `photoURL`. |
| `room:updated` | Servidor a cliente | Envía los datos actuales de la sala y el indicador `anfitrion` para ese usuario. |
| `room:closed` / `room:error` | Servidor a cliente | Notifica el cierre o la pérdida de acceso, o un error de seguimiento de la sala. |
| `room:history` | Cliente a servidor | Recibe `null` para cargar la página más reciente o el cursor del mensaje más antiguo visible. Responde con `{ pagina: { mensajes, hayAnteriores } }` o `{ error }`. |
| `room:send` | Cliente a servidor | Recibe `{ id, texto }` con un UUID y hasta 1000 caracteres. Confirma con `{ mensaje }` o `{ error }`. En un reintento conserva el mismo UUID para evitar duplicados. |
| `room:message` | Servidor a sala | Publica un mensaje nuevo con `id`, `uid`, `nombre`, `texto`, `fecha` ISO y `cursor`. |

El cursor de historial contiene `id`, `seconds` y `nanoseconds`. Al reconectar, el cliente vuelve a autenticar y entrar en la sala. Obtén un token vigente antes de iniciar una conexión nueva.

### Señalización y medios

| Evento | Dirección | Contenido |
| --- | --- | --- |
| `av:join` | Cliente a servidor | Registra la sesión AV y devuelve `iceServers`. |
| `av:participants` | Servidor a sala | Lista de sesiones AV con ID de conexión, nombre y estados `mic`, `cam`, `pantalla` y `audioPantalla`. `mediosSeparados` indica que el cliente soporta pistas separadas de cámara, micrófono y presentación. Se envía también a quienes llegan tarde. |
| `av:signal` | Entre pares vía servidor | ID de conexión del destinatario y una oferta/respuesta SDP o candidato ICE. El servidor agrega el origen y comprueba la pertenencia a la sala. |
| `av:state` | Cliente a servidor | Actualiza estados y responde `{ aceptado }`. Varias sesiones pueden presentar al mismo tiempo. |
| `av:leave` | Cliente a servidor | Retira la sesión AV y su presentación. Las demás presentaciones siguen activas. |

Sin una lista ICE válida, el servicio usa STUN de Google. Para redes que bloquean la conexión directa, configura `WEBRTC_ICE_URLS` con servidores TURN y establece `WEBRTC_TURN_USERNAME` y `WEBRTC_TURN_CREDENTIAL` en el servicio de tiempo real. Usa credenciales TURN dedicadas al servicio. El navegador las recibe después de que el servidor autoriza la sala. La ruta `/health` reporta si hay STUN y TURN configurados sin revelar credenciales. Configura CORS para el origen del frontend e indica la URL HTTPS del servicio en Vercel. La captura requiere HTTPS o localhost.

Ejecuta la regresión local con `npx firebase-tools@14 emulators:exec --project demo-sprint45 --config test/firebase.json --only auth,firestore "npm test"`. El escenario comprueba salas, chat, presencia, aislamiento de ofertas y presentaciones simultáneas. La transmisión de video y audio entre dispositivos se comprueba desde la interfaz.

## Integrantes (Equipo 5)
* **Sergio Andrés Rodríguez Trujillo** – 202372227
* **Mosorongo Duarte Nicolas Felipe** – 202610121
* **Satizabal Ortiz Yiseiri Yanua** – 202455301

## Stack
Node.js 22 + TypeScript · Express 5 · Firebase Authentication (correo y Google) · Firestore · Swagger UI · Docker · Render

## Estructura
```
src/
├── config/firebase.ts          # Admin SDK (db y auth)
├── middlewares/                # auth.middleware (401 «no autorizado») y manejo de errores
├── validators/user.validator.ts# Validación de datos de entrada
├── routes/                     # user.routes, mensajeRoutes, index (/health)
├── services/                   # Lógica de negocio
├── repositories/               # Acceso a Firestore
├── swagger.ts                  # Genera swagger-output.json
└── app.ts / index.ts
```

## Autenticación
1. El frontend inicia sesión con Firebase Authentication (correo/contraseña o Google).
2. El frontend envía el ID token: `Authorization: Bearer <token>`.
3. La API verifica el token en **cada petición privada**; sin sesión válida responde `401 {"error":"no autorizado"}`.

## Endpoints (prefijo `/api/v1`)
| Método | Ruta | Acceso | Descripción |
|---|---|---|---|
| GET | `/health` | Público | Estado del servicio |
| POST | `/users/me` | Privado | Crea el perfil (`username` y `displayName` obligatorios) |
| GET | `/users/me` | Privado | Devuelve el perfil |
| PATCH | `/users/me` | Privado | Actualiza `username`, `displayName`, `photoURL`, `bio` |
| PATCH | `/users/me/email` | Privado | Actualiza el correo de Firebase Auth. Requiere inicio de sesión en los últimos 10 minutos |
| DELETE | `/users/me` | Privado | Elimina el perfil, las salas propias y la cuenta de Firebase Auth. Libera el nombre de usuario |
| GET | `/rooms` | Privado | Lista las salas creadas por el usuario autenticado |
| POST | `/rooms` | Privado | Crea una sala con ID generado en Firestore |
| GET | `/rooms/:id` | Privado | Devuelve los datos de una sala accesible e indica si el solicitante es anfitrión |
| PATCH | `/rooms/:id` | Privado | Renombra una sala propia con `{ "nombre": "..." }` |
| DELETE | `/rooms/:id` | Privado | Elimina una sala propia |
| POST | `/rooms/:id/livekit-token` | Privado | Emite un token temporal cuando LiveKit está configurado y el solicitante tiene acceso |
| GET | `/1/:id` | Privado | Consulta de prueba a Firestore |

Firestore reserva el nombre de usuario sin distinguir mayúsculas. Firebase Auth es la fuente del correo y comprueba su unicidad. Ambas colisiones devuelven `409` con el campo en `details`. Para salas ajenas se devuelve el mismo `404` que para un ID inexistente.

El borrado de cuenta quita los datos del perfil y libera su nombre, elimina las salas por lotes y termina eliminando la cuenta de Auth. Una marca temporal bloquea altas de perfil y salas durante el proceso. Si el borrado falla antes de eliminar Auth, se puede reintentar con la misma cuenta. La colección de mensajes de diagnóstico es compartida y queda fuera del borrado porque no contiene registros por usuario.

## Configuración local
Clona los dos repositorios como carpetas hermanas con sus nombres originales. Copia cada `.env.example` a `.env` y completa las variables. Incluye `http://localhost:5173` en `CORS_ORIGIN` de la API.

Desde el repositorio del backend, levanta los tres contenedores con:

```sh
docker compose --env-file ../salon_colaboratico_front/.env up --build
```

Los puertos locales son 5173 para el frontend, 3000 para la API y 3001 para Socket.IO. El frontend usa Firebase Auth desde el navegador y consulta los datos por HTTP a la API.

### Prueba con emuladores

Firebase CLI actual requiere Java 21 o superior. Con Java 17 puedes ejecutar la misma prueba usando `firebase-tools@14.12.1`.

```sh
npm ci
npx firebase-tools emulators:exec --config test/firebase.json --project demo-sprint2 --only auth,firestore "npm test"
```

### Socket.IO

El servicio usa la ruta estándar `/socket.io/`. Envía el ID token de Firebase en `auth.token`; el servidor responde con `session:ready` y el `uid`. Rechaza tokens ausentes, inválidos o revocados y cierra la conexión cuando expira el token. Para reconectar, el cliente debe enviar un token vigente.

```js
const socket = io(urlTiempoReal, {
  auth: { token: await auth.currentUser.getIdToken() },
});
socket.on("session:ready", ({ uid }) => console.log(uid));
```

`GET /health` comprueba la disponibilidad de este servicio sin iniciar sesión.

## Swagger
Cada vez que agregues o cambies un endpoint, regenera la documentación y súbela al repositorio:
```
npm run swagger
```
Disponible en `/api-docs` (en Render: `https://<tu-servicio>.onrender.com/api-docs`). Usa **Authorize** y pega el ID token para probar rutas privadas.

## Firestore

La API usa el Admin SDK. Las colecciones `users`, `usernames` y `rooms` deben impedir el acceso directo desde clientes en las reglas del proyecto de Firebase.

## Despliegue
**API en Render.** Conserva el Web Service de la API con `Dockerfile` y el health check `/api/v1/health`.

**Socket.IO en Render.** Crea un Web Service Docker con `Dockerfile.realtime` y el health check `/health`. El archivo `render.yaml` describe este servicio. Ambos servicios usan el mismo proyecto de Firebase y requieren `CORS_ORIGIN`, `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL` y `FIREBASE_PRIVATE_KEY`. Render asigna `PORT`.

**Frontend en Vercel.** Configura `VITE_API_URL` con la URL de la API de Render y las variables `VITE_FIREBASE_*` del proyecto web.

## Seguridad de credenciales
Las claves viven solo en variables de entorno. `.env` está en `.gitignore` y `.dockerignore`; el repositorio solo contiene `.env.example`.
