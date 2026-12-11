import swaggerAutogen from 'swagger-autogen';

const doc = {
  info: {
    version: 'v1.1.0',
    title: 'Salon Colaborativo API',
    description: 'SalonColaborativo es una plataforma que permite la interacción sincronica entre usuarios por medio de chats, videollamadas, compartir pantalla y otras herramientas basicas de apoyo al estudio.\n\nAutenticación: inicia sesión en el frontend con Firebase (correo o Google) y envía el ID token en `Authorization: Bearer <token>`. En Swagger usa el botón **Authorize**.'
  },
  basePath: '/api/v1',
  tags: [
    { name: 'Sistema', description: 'Estado del servicio' },
    { name: 'Usuarios', description: 'Perfiles de usuario (requieren sesión)' },
    { name: 'Salas', description: 'Gestión de salas propias (requiere sesión)' },
    { name: 'Mensajes', description: 'Consulta de mensajes (requieren sesión)' }
  ],
  securityDefinitions: {
    bearerAuth: {
      type: 'apiKey',
      in: 'header',
      name: 'Authorization',
      description: 'Escribe: Bearer <ID token de Firebase>'
    }
  },
  definitions: {
    ActualizarCorreo: { $email: 'nuevo@correo.com' },
    CrearSala: {
      $nombre: 'Grupo de cálculo',
      $materia: 'Matemáticas',
      descripcion: 'Preparación del parcial',
      $publica: false
    },
    RenombrarSala: { $nombre: 'Grupo de cálculo II' },
    Sala: {
      id: '9u0XbRiQ30FP63sfwP4z',
      ownerUid: 'firebase-uid',
      nombre: 'Grupo de cálculo',
      materia: 'Matemáticas',
      descripcion: 'Preparación del parcial',
      publica: false,
      createdAt: '2026-11-17T15:00:00.000Z'
    },
    Diagnostico: { message: 'Conexión con Firestore funcionando' },
    SalaConRol: {
      id: '9u0XbRiQ30FP63sfwP4z',
      nombre: 'Grupo de cálculo',
      materia: 'Matemáticas',
      descripcion: 'Preparación del parcial',
      publica: true,
      createdAt: '2026-11-17T15:00:00.000Z',
      anfitrion: false
    },
    TokenLiveKit: { token: 'jwt-de-sala', serverURL: 'wss://livekit.example.com' },
    Error: { error: 'no autorizado' },
    ErrorValidacion: {
      error: 'Datos inválidos',
      details: [{ field: 'username', message: 'El nombre de usuario ya está en uso' }]
    },
    CrearPerfil: {
      $username: 'nico_dev',
      $displayName: 'Nicolás Mosorongo',
      photoURL: 'https://example.com/foto.png',
      bio: 'Estudiante de Univalle'
    },
    ActualizarPerfil: {
      username: 'nico_dev',
      displayName: 'Nicolás Mosorongo',
      photoURL: 'https://example.com/foto.png',
      bio: 'Estudiante de Univalle'
    },
    Perfil: {
      uid: 'k3J9...firebase-uid',
      email: 'nico@correo.com',
      username: 'nico_dev',
      displayName: 'Nicolás Mosorongo',
      photoURL: 'https://example.com/foto.png',
      bio: 'Estudiante de Univalle',
      provider: 'password',
      createdAt: '2026-11-12T15:00:00.000Z',
      updatedAt: '2026-11-12T15:00:00.000Z'
    }
  }
};

const outputFile = './src/swagger-output.json';
const endpointsFiles = ['src/routes/index.ts'];

swaggerAutogen({ autoHeaders: false })(outputFile, endpointsFiles, doc);
