---
name: crazyfotos-drive
description: Mejora con los estilos de marca de CrazyFotos (Oppein cálido / Alhaja Home frío y luminoso) las fotos de una carpeta de Google Drive y guarda las copias en la subcarpeta «Fotos mejoradas - CrazyFotos» dentro de esa misma carpeta. Úsala cuando el usuario pida mejorar, retocar o aplicar el estilo Oppein o Alhaja Home a fotos de Drive o de una carpeta.
---

# CrazyFotos Drive

Aplica a fotos de Google Drive los mismos estilos que la web CrazyFotos Studio
(https://crazyfotos-studio.vercel.app) y deja las copias mejoradas en una subcarpeta de la
misma carpeta. Responde al usuario en español.

## Cómo llega a las fotos
Las fotos de cámara pesan 10–20 MB y el conector de Google Drive de Claude solo descarga
hasta 10 MB (y pasaría la foto por el contexto). Por eso se trabaja sobre **Google Drive para
escritorio**, que muestra el Drive como una unidad de Windows (normalmente `G:\`):

- `G:\Mi unidad\...` para las carpetas propias (en esta PC: unidad G:, cuenta de CrazyMinds; instalado el 2026-12-10).
- `G:\Unidades compartidas\...` para unidades compartidas.
- Las carpetas «Compartidas conmigo» solo aparecen si el usuario les añade un acceso
  directo a «Mi unidad» desde drive.google.com (clic derecho → Organizar → Añadir acceso directo).

Comprobar que existe con PowerShell: `Get-PSDrive -PSProvider FileSystem` y buscar la raíz
que contiene `Mi unidad` / `My Drive`. Si Drive para escritorio no está instalado o no ha
iniciado sesión, decírselo al usuario y no seguir.

El conector de Drive (`search_files`) sirve para encontrar la carpeta por nombre y conocer
su ruta (`parentId` hacia arriba) cuando el usuario no sabe dónde está.

## Pasos
1. Entender la petición: carpeta, estilo (`oppein` u `alhaja`; si no lo dice, preguntar)
   y formato (JPG por defecto; PNG si lo pide).
2. Localizar la carpeta en la unidad de Drive. Si hay varias con ese nombre, preguntar.
3. Detectar solo las fotos con
   `node "C:\Users\ADMIN\.claude\skills\crazyfotos-drive\scripts\improve.js" --list --in "<carpeta>"`.
   Cuenta JPG, PNG, WebP, TIFF, HEIC y RAW (ARW, NEF, CR2, CR3, DNG, RAF, ORF, RW2…) e ignora
   el resto (MP4, MP3, MOV, documentos…). Decir cuántas fotos hay y cuántos archivos se ignoran;
   pedir confirmación antes de empezar si son más de 50.
4. Ejecutar (con la ruta de Node instalada en la PC):
   ```
   node "C:\Users\ADMIN\.claude\skills\crazyfotos-drive\scripts\improve.js" --style oppein --in "<carpeta>" --out "<carpeta>\Fotos mejoradas - CrazyFotos"
   ```
   Imprime una línea JSON por foto (`ok`, `out` o `error`). Tarda ~3 s por foto de 24 MP.
   Para muchas fotos, ejecutarlo en segundo plano.
5. Informar: cuántas se guardaron, dónde, y cuáles fallaron con su motivo. Drive para
   escritorio sube la subcarpeta solo; puede tardar unos minutos en verse en drive.google.com.

## Reglas
- Nunca modificar, mover ni borrar los originales; escribir solo en la subcarpeta
  «Fotos mejoradas - CrazyFotos».
- Si ya existe una copia con el mismo nombre, el script la sobrescribe: avisar antes de
  repetir una carpeta ya procesada con el mismo estilo.
- RAW (ARW, NEF, CR2, DNG…): se usa la vista previa JPEG que la cámara guarda dentro del
  archivo. Muchas cámaras (p. ej. Sony ARW) la guardan más pequeña que la foto (≈1616×1080);
  decirle al usuario el tamaño resultante. Para revelar el RAW completo, usar Lightroom/Photoshop
  y procesar después el JPG exportado.
- Videos, audio y otros archivos nunca se tocan.
- Con Drive para escritorio, las fotos que no están guardadas en la PC se descargan al leerlas;
  con internet lento pueden dar «ETIMEDOUT». Reintentar esas fotos más tarde o pedir al
  usuario que marque la carpeta como «Disponible sin conexión» (clic derecho en G:).
- Los ajustes de cada estilo están en `scripts/improve.js` (`STYLES`) y deben coincidir con
  `BRAND_STYLES` de `app.js` en el repo EnrryGraph/crazyfotos-studio. Si se cambian en uno,
  cambiarlos en el otro.

## Nombres de salida
`<nombre original>_Oppein.jpg` o `<nombre original>_AlhajaHome.jpg`, en sRGB, calidad 92,
con la orientación EXIF ya aplicada. Los RAW salen como `<nombre>_RAW_Oppein.jpg` para no pisar
la copia del JPG del mismo nombre.

## Carpeta de pruebas
`C:\Users\ADMIN\CrazyFotos Pruebas` es para probar: la tarea programada de Windows
«CrazyFotos - Limpiar pruebas» (cada minuto, script `C:\Users\ADMIN\.crazyfotos\limpiar-pruebas.ps1`)
borra cada archivo 5 minutos después de aparecer, también las copias mejoradas. Registro en
`C:\Users\ADMIN\.crazyfotos\limpieza.log`. Avisar al usuario de que mire los resultados antes
de 5 minutos. Nunca usar esa carpeta para fotos que haya que conservar.
