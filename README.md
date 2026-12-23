# Spot navideño IVB · Entrega de fotos casi en tiempo real

Flujo: la familia llena el formulario en su celular → recibe un QR personal → el operador lo escanea en la estación → las fotos que exporta Lightroom se suben solas, se les pone el marco y el mensaje, y aparecen en el celular de la familia. Un minuto después le llega un correo con el enlace.

## Páginas
| Ruta | Quién la usa |
|---|---|
| `/` | Las familias (QR impreso del pendón) |
| `/f/CODIGO` | Página personal de cada familia (código QR + fotos) |
| `/estacion` | El operador, en la Acer (pide la clave de estación) |

## Variables de entorno (Render)
| Variable | Para qué |
|---|---|
| `DATABASE_URL` | Base de datos Postgres |
| `CLAVE_ESTACION` | Clave para entrar a `/estacion` y para el subidor |
| `SMTP_USER` | `multimedia@iglesiaverticalbarranquilla.com` |
| `SMTP_PASS` | Contraseña de aplicación de Google de esa cuenta (16 letras). Sin ella, el correo queda "simulado". |
| `CORREO_ESPERA_SEG` | Segundos sin fotos nuevas antes de enviar el correo (60) |
| `FAMILIA_ACTIVA_MIN` | Minutos sin actividad para liberar la familia activa (5) |
| `CONSERVAR_HASTA` | Fecha que aparece en la autorización (31 de enero de 2027) |

## Cambiar el marco
1. Exporta el marco de Illustrator como **PNG transparente** y reemplaza `assets/marco.png`.
2. En `assets/marco.json` ajusta, en píxeles del PNG:
   - `ancho` / `alto`: tamaño del PNG.
   - `foto`: la ventana donde va la foto (x, y, ancho, alto). La foto se recorta al centro para llenarla.
   - `texto`: la caja donde va el mensaje (máximo 2 líneas; el tamaño baja solo si no cabe).
3. La tipografía del mensaje es `assets/mensaje.ttf` (Crimson Text SemiBold Italic, licencia OFL). Puedes cambiarla por otra .ttf.

## Subidor en la Acer (carpeta `uploader/`)
1. Instala Python 3 desde python.org (marca "Add python.exe to PATH").
2. Copia `config.ejemplo.ini` como `config.ini` y completa la url, la clave y la carpeta de exportación.
3. Doble clic en `INICIAR_SUBIDOR.bat` y deja la ventana abierta.
Las fotos subidas pasan a `enviadas\`; si no hay familia activa, la foto espera y sale sola cuando escaneas.

## Exportación en Lightroom (ajuste predefinido)
- Destino: la carpeta de `config.ini` (ej. `C:\Spot Navidad\Exportadas`), sin subcarpetas.
- JPEG, calidad 85–90, sRGB, lado largo ~2400 px, **sin marca de agua** (el marco lo pone la web).
- Recorte 4:5 vertical para que coincida con la ventana del marco.
- Exportar con el ajuste anterior: `Ctrl+Alt+Shift+E`.

## Desarrollo local
```
DATABASE_URL=postgres://usuario:clave@localhost:5432/spot CLAVE_ESTACION=prueba npm start
```
