# Google Drive en CrazyFotos Studio

El botón «Elegir carpeta de Google Drive» de la sección principal queda oculto hasta que se
rellenan tres valores públicos al principio de `drive.js` (proyecto de Google Cloud
`crazyfotos-studio`). Ninguno es secreto (Google los diseña para ir en el navegador), pero hay
que restringirlos a este sitio. Sin ellos solo se ofrece «Elegir carpeta».

## Qué hace
1. **Elegir carpeta de Google Drive**: la primera vez, Google pide permiso (`drive`: ver la
   carpeta que el usuario indique y crear la subcarpeta dentro). Luego abre el selector oficial
   de Google para elegir la carpeta. También se puede **pegar el enlace** de una carpeta.
2. La página lista solo las fotos (JPG, PNG, WebP y RAW) y muestra sus miniaturas.
3. **Mejorar N fotos**: aplica Oppein o Alhaja Home a resolución completa y sube las copias a
   `<carpeta>/Fotos mejoradas - CrazyFotos/` como `nombre_Oppein.jpg`, etc. Si ya existe una con
   el mismo nombre, se reemplaza su contenido.
4. **Elegir carpeta del ordenador** sigue disponible al lado (guarda en la carpeta o en un ZIP).

Los originales nunca se modifican. Las fotos solo viajan entre Drive y el navegador.

## Configuración (una vez, en https://console.cloud.google.com)
1. Crear un proyecto, p. ej. «CrazyFotos Studio». Anotar el **número de proyecto** → `GOOGLE_APP_ID`.
2. *APIs y servicios → Biblioteca*: habilitar **Google Drive API** y **Google Picker API**.
3. *Pantalla de consentimiento de OAuth*: tipo Externo, nombre «CrazyFotos Studio», logo,
   ámbito `.../auth/drive`. Mientras esté en «Prueba», añadir los correos que la usarán.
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
