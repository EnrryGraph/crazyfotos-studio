# Google Drive en CrazyFotos Studio

El botón «Elegir fotos de Google Drive» de la sección principal queda oculto hasta que se
rellenan tres valores públicos al principio de `drive.js` (proyecto de Google Cloud
`crazyfotos-studio`). Ninguno es secreto (Google los diseña para ir en el navegador), pero hay
que restringirlos a este sitio. Sin ellos solo se ofrece «Elegir carpeta».

## Qué hace
1. **Elegir fotos de Google Drive**: Google pide permiso (`drive.file`: solo los archivos que la
   persona marca y los que crea la web) y abre su selector oficial para marcar las fotos.
   Este permiso no es sensible: entra cualquier cuenta, sin aviso de «app no verificada» ni el
   límite de 100 personas. A cambio, no se puede leer una carpeta entera ni abrir su enlace.
2. La página lista solo las fotos (JPG, PNG, WebP y RAW) y muestra sus miniaturas.
3. **Mejorar N fotos**: aplica Oppein, Alhaja Home o Estilo Libre a resolución completa y sube las copias a
   `Mi unidad/Fotos mejoradas - CrazyFotos/` como `nombre_Oppein.jpg`, etc. Si se repite la
   misma foto, se reemplaza su copia.
4. **Elegir carpeta del ordenador** sigue disponible al lado (guarda en la carpeta o en un ZIP).

Los originales nunca se modifican. Las fotos solo viajan entre Drive y el navegador.

## Configuración (una vez, en https://console.cloud.google.com)
1. Crear un proyecto, p. ej. «CrazyFotos Studio». Anotar el **número de proyecto** → `GOOGLE_APP_ID`.
2. *APIs y servicios → Biblioteca*: habilitar **Google Drive API** y **Google Picker API**.
3. *Pantalla de consentimiento de OAuth*: tipo Externo, nombre «CrazyFotos Studio», logo,
   ámbito `.../auth/drive.file`. Publicada («En producción») desde el 10 de diciembre de 2026.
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
