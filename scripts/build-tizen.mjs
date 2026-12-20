// Empaquetador de nexoratv para Samsung Tizen TV (dist-tizen + nexoratv-tizen-unsigned.wgt) y bundle Web
import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';

const ROOT = process.cwd();
const OUT_TIZEN = path.join(ROOT, 'dist-tizen');
const OUT_RELEASES = path.join(ROOT, 'dist-installers');

function copyRecursive(src, dest) {
  if (!fs.existsSync(src)) return;
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

fs.rmSync(OUT_TIZEN, { recursive: true, force: true });
fs.mkdirSync(OUT_TIZEN, { recursive: true });
fs.mkdirSync(OUT_RELEASES, { recursive: true });

// Copiar archivos web de nexoratv
for (const item of ['index.html', 'manifest.webmanifest', 'sw.js', 'css', 'js', 'assets', 'data']) {
  copyRecursive(path.join(ROOT, item), path.join(OUT_TIZEN, item));
}

// Inyectar el puente de control remoto Samsung Tizen en dist-tizen/index.html
const htmlPath = path.join(OUT_TIZEN, 'index.html');
let html = fs.readFileSync(htmlPath, 'utf8');
if (!html.includes('js/tizen-keys.js')) {
  html = html.replace('</body>', '  <script src="js/tizen-keys.js" defer></script>\n</body>');
  fs.writeFileSync(htmlPath, html);
}

// Copiar manifiesto e ícono de Tizen
copyRecursive(path.join(ROOT, 'tizen/config.xml'), path.join(OUT_TIZEN, 'config.xml'));
if (fs.existsSync(path.join(ROOT, 'tizen/icon.png'))) {
  copyRecursive(path.join(ROOT, 'tizen/icon.png'), path.join(OUT_TIZEN, 'icon.png'));
}

// Generar paquete WGT (sin firmar, listo para firmar con tizen package -t wgt -s <PERFIL>) y bundle web .zip
const wgtPath = path.join(OUT_RELEASES, 'nexoratv-tizen-unsigned.wgt');
const webZipPath = path.join(OUT_RELEASES, 'nexoratv-web.zip');
fs.rmSync(wgtPath, { force: true });
fs.rmSync(webZipPath, { force: true });

execSync(`zip -qr "${wgtPath}" .`, { cwd: OUT_TIZEN });
execSync(`zip -qr "${webZipPath}" index.html manifest.webmanifest sw.js css js assets data`, { cwd: ROOT });

console.log('Generado:', wgtPath);
console.log('Generado:', webZipPath);
