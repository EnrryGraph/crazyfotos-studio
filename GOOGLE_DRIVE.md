# Google Drive en CrazyFotos Studio

La sección «Mejora las fotos de una carpeta de Drive» queda oculta hasta que se rellenan
tres valores públicos al principio de `drive.js`. Ninguno es secreto (Google los diseña
para ir en el navegador), pero hay que restringirlos a este sitio.

## Qué hace
1. **Conectar Google Drive**: ventana de Google para dar permiso `drive.file`
   (la app solo ve lo que el usuario elige y lo que ella crea).
2. **Elegir carpeta y fotos**: selector oficial de Google (primero la carpeta, luego las fotos).
3. **Mejorar y guardar en Drive**: aplica Oppein o Alhaja Home a resolución completa y sube
   las copias a `<carpeta>/Fotos mejoradas - CrazyFotos/` como `nombre_Oppein.jpg`, etc.
4. **Editar a mano**: abre una foto de Drive en el editor; después, «Guardar en Google Drive»
   la sube a la misma subcarpeta como `nombre_Editada.jpg`.

Los originales nunca se modifican. Las fotos solo viajan entre Drive y el navegador.

## Configuración (una vez, en https://console.cloud.google.com)
1. Crear un proyecto, p. ej. «CrazyFotos Studio». Anotar el **número de proyecto** → `GOOGLE_APP_ID`.
2. *APIs y servicios → Biblioteca*: habilitar **Google Drive API** y **Google Picker API**.
3. *Pantalla de consentimiento de OAuth*: tipo Externo, nombre «CrazyFotos Studio», logo,
   ámbito `.../auth/drive.file`. Mientras esté en «Prueba», añadir los correos que la usarán.
4. *Credenciales → Crear ID de cliente OAuth* (Aplicación web). Orígenes de JavaScript
   autorizados: `https://crazyfotos-studio.vercel.app` (y `http://localhost:8765` para pruebas).
   → `GOOGLE_CLIENT_ID`.
5. *Credenciales → Crear clave de API*. Restringirla a *Sitios web*
   `https://crazyfotos-studio.vercel.app/*` y a la API *Google Picker API*. → `GOOGLE_API_KEY`.
6. Pegar los tres valores en `drive.js`, subir a GitHub y Vercel publica solo.

Para ver la sección sin credenciales (solo diseño): `/?drive-preview`.

## Seguridad
- `vercel.json` permite solo los dominios de Google necesarios (CSP) y
  `Cross-Origin-Opener-Policy: same-origin-allow-popups` para la ventana de inicio de sesión.
- El token de acceso vive solo en memoria y caduca en una hora; no se guarda.
