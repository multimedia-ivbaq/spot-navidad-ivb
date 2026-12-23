"""
Spot navideño IVB · Subidor de fotos (Windows / Mac / Linux)

Vigila la carpeta donde Lightroom exporta las fotos y sube cada una a la estación.
La web le pone el marco y el mensaje y se la entrega a la familia activa.

Solo usa la librería estándar de Python 3 (no hay que instalar nada más).
Configuración: archivo config.ini en esta misma carpeta.
"""
import configparser
import json
import os
import re
import shutil
import sys
import time
import unicodedata
import urllib.error
import urllib.request

AQUI = os.path.dirname(os.path.abspath(__file__))
EXTENSIONES = (".jpg", ".jpeg")


def cargar_config():
    cfg = configparser.ConfigParser()
    ruta = os.path.join(AQUI, "config.ini")
    if not cfg.read(ruta, encoding="utf-8"):
        sys.exit(f"No encontré {ruta}. Copia config.ejemplo.ini como config.ini y complétalo.")
    s = cfg["estacion"]
    url = s.get("url", "").rstrip("/")
    clave = s.get("clave", "")
    carpeta = os.path.expandvars(os.path.expanduser(s.get("carpeta", "")))
    if not url or not carpeta:
        sys.exit("Falta 'url' o 'carpeta' en config.ini")
    os.makedirs(carpeta, exist_ok=True)
    copia = os.path.expandvars(os.path.expanduser(s.get("copia_drive", "").strip()))
    if copia:
        os.makedirs(copia, exist_ok=True)
    return url, clave, carpeta, copia


def guardar_copia(url, copia, respuesta, nombre_original):
    """Descarga la foto final (con marco) y la guarda en la carpeta de Google Drive para escritorio."""
    try:
        datos = json.loads(respuesta)
        sin_tildes = unicodedata.normalize("NFKD", datos.get("familia", "")).encode("ascii", "ignore").decode()
        familia = re.sub(r"[^A-Za-z0-9 ._-]", "", sin_tildes).strip() or "Familia"
        with urllib.request.urlopen(url + datos["foto"], timeout=60) as r:
            imagen = r.read()
        base = os.path.splitext(nombre_original)[0]
        destino = os.path.join(copia, f"{familia.replace(' ', '-')}_{base}.jpg")
        with open(destino, "wb") as f:
            f.write(imagen)
        return True
    except Exception as e:
        print(f"[{hora()}] ⚠️  No se pudo guardar la copia en Drive ({e}). La foto sí le llegó a la familia.")
        return False


def hora():
    return time.strftime("%H:%M:%S")


def subir(url, clave, ruta):
    with open(ruta, "rb") as f:
        datos = f.read()
    req = urllib.request.Request(
        f"{url}/api/estacion/foto",
        data=datos,
        method="POST",
        headers={"Content-Type": "image/jpeg", "x-clave": clave, "User-Agent": "subidor-ivb/1.0"},
    )
    try:
        with urllib.request.urlopen(req, timeout=90) as r:
            return r.status, r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")


def mover(ruta, subcarpeta):
    destino_dir = os.path.join(os.path.dirname(ruta), subcarpeta)
    os.makedirs(destino_dir, exist_ok=True)
    base = os.path.basename(ruta)
    destino = os.path.join(destino_dir, base)
    n = 1
    while os.path.exists(destino):
        nombre, ext = os.path.splitext(base)
        destino = os.path.join(destino_dir, f"{nombre}_{n}{ext}")
        n += 1
    shutil.move(ruta, destino)


def main():
    try:  # la consola de Windows a veces no acepta emojis
        sys.stdout.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
    except Exception:
        pass
    url, clave, carpeta, copia = cargar_config()
    print("=" * 60)
    print(" Spot navideño IVB · Subidor de fotos")
    print(f" Vigilando: {carpeta}")
    print(f" Estación:  {url}")
    print(f" Copia en Drive: {copia or '(desactivada)'}")
    print(" Deja esta ventana abierta. Ctrl+C para salir.")
    print("=" * 60)

    tamanos = {}  # ruta -> tamaño visto en la vuelta anterior (para saber si Lightroom terminó de escribir)
    fallos = {}
    aviso_sin_familia = 0

    while True:
        try:
            archivos = sorted(
                (os.path.join(carpeta, a) for a in os.listdir(carpeta) if a.lower().endswith(EXTENSIONES)),
                key=lambda p: os.path.getmtime(p),
            )
        except FileNotFoundError:
            archivos = []

        for ruta in archivos:
            try:
                tam = os.path.getsize(ruta)
                edad = time.time() - os.path.getmtime(ruta)
            except OSError:
                continue
            if tam == 0 or tamanos.get(ruta) != tam or edad < 1.0:
                tamanos[ruta] = tam  # todavía se está escribiendo; se revisa en la siguiente vuelta
                continue

            nombre = os.path.basename(ruta)
            try:
                estado, cuerpo = subir(url, clave, ruta)
            except Exception as e:  # sin internet, servidor dormido, etc.
                print(f"[{hora()}] ⚠️  Sin conexión con la estación ({e.__class__.__name__}). Reintento en 3 s…")
                time.sleep(3)
                break

            if estado == 200:
                print(f"[{hora()}] ✅ {nombre} enviada")
                if copia:
                    guardar_copia(url, copia, cuerpo, nombre)
                mover(ruta, "enviadas")
                tamanos.pop(ruta, None)
                fallos.pop(ruta, None)
            elif estado == 409:
                if time.time() - aviso_sin_familia > 10:
                    print(f"[{hora()}] ⏸️  {nombre}: no hay familia activa. ESCANEA EL CÓDIGO; la foto saldrá sola.")
                    aviso_sin_familia = time.time()
                break  # respeta el orden: espera a que haya familia
            elif estado == 401:
                print(f"[{hora()}] ❌ Clave incorrecta en config.ini. Corrígela y vuelve a abrir el programa.")
                time.sleep(10)
                break
            else:
                fallos[ruta] = fallos.get(ruta, 0) + 1
                print(f"[{hora()}] ⚠️  {nombre}: error {estado} ({cuerpo[:120]}). Intento {fallos[ruta]}/5")
                if fallos[ruta] >= 5:
                    mover(ruta, "con_error")
                    print(f"[{hora()}] ❌ {nombre} movida a 'con_error'. Revísala.")
                    fallos.pop(ruta, None)
                time.sleep(2)

        time.sleep(1)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nSubidor detenido.")
