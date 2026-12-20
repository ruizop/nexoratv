// Empaquetador optimizado de nexoratv para Samsung Tizen TV (dist-tizen + nexoratv-tizen-unsigned.wgt) y bundle Web
// Convierte los módulos ES a un único bundle clásico (sin type="module" ni errores CORS en file:// de Tizen)
// e incrusta data/health.json + hls.min.js local para arranque instantáneo en Smart TV.

import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';

const ROOT = process.cwd();
const JS_DIR = path.join(ROOT, 'js');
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

// Empaquetador ligero sin dependencias externas para módulos ES relativos (./*.js) -> bundle IIFE compatible con file:// en Tizen
function bundleEsModules(entryRel) {
  const visited = new Map();

  function transformModule(relPath) {
    const norm = relPath.startsWith('./') ? relPath : './' + relPath;
    if (visited.has(norm)) return;
    visited.set(norm, ''); // marcador anti-ciclo

    const absPath = path.join(JS_DIR, norm.replace(/^\.\//, ''));
    let src = fs.readFileSync(absPath, 'utf8');
    const deps = [];

    // 1. Transformar import { a, b as c } from './mod.js';
    src = src.replace(
      /^\s*import\s*\{([\s\S]*?)\}\s*from\s*['"](\.\/[^'"]+)['"]\s*;?/gm,
      (_, specifiers, target) => {
        deps.push(target);
        const bindings = specifiers
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .map((s) => {
            const m = s.match(/^(\w+)\s+as\s+(\w+)$/);
            return m ? `${m[1]}: ${m[2]}` : s;
          })
          .join(', ');
        return `const { ${bindings} } = __req(${JSON.stringify(target)});`;
      }
    );

    // 2. Transformar exports nombrados (export const / export function / export async function)
    const exportedNames = [];
    src = src.replace(/^\s*export\s+(async\s+)?function\s+(\w+)/gm, (_, asyncKw, name) => {
      exportedNames.push(name);
      return `${asyncKw || ''}function ${name}`;
    });
    src = src.replace(/^\s*export\s+(const|let|var)\s+(\w+)/gm, (_, decl, name) => {
      exportedNames.push(name);
      return `${decl} ${name}`;
    });

    for (const d of deps) transformModule(d);

    const exportAssign = exportedNames.map((n) => `  __exp.${n} = ${n};`).join('\n');
    const factory = `  ${JSON.stringify(norm)}: function(__exp, __req) {\n${src}\n${exportAssign}\n  }`;
    visited.set(norm, factory);
  }

  transformModule(entryRel);

  return `/* nexoratv Tizen TV bundle (classic IIFE, zero file:// CORS issues) */
(function () {
  var __mods = {
${[...visited.values()].join(',\n')}
  };
  var __cache = {};
  function __req(id) {
    if (__cache[id]) return __cache[id].exports;
    if (!__mods[id]) throw new Error('Module not found: ' + id);
    var m = { exports: {} };
    __cache[id] = m;
    __mods[id](m.exports, __req);
    return m.exports;
  }
  __req(${JSON.stringify(entryRel)});
})();
`;
}

async function main() {
  fs.rmSync(OUT_TIZEN, { recursive: true, force: true });
  fs.mkdirSync(OUT_TIZEN, { recursive: true });
  fs.mkdirSync(OUT_RELEASES, { recursive: true });

  // Copiar recursos base para Tizen (sin SW ni módulos sueltos)
  for (const item of ['index.html', 'manifest.webmanifest', 'css', 'assets', 'data']) {
    copyRecursive(path.join(ROOT, item), path.join(OUT_TIZEN, item));
  }
  fs.mkdirSync(path.join(OUT_TIZEN, 'js'), { recursive: true });

  // 1. Generar bundle clásico único para Tizen TV (0 errores CORS en file://)
  const bundleCode = bundleEsModules('./app.js');
  fs.writeFileSync(path.join(OUT_TIZEN, 'js/nexoratv-bundle.js'), bundleCode);

  // 2. Copiar puente de teclas Samsung Tizen
  copyRecursive(path.join(ROOT, 'js/tizen-keys.js'), path.join(OUT_TIZEN, 'js/tizen-keys.js'));

  // 3. Incrustar data/health.json como JS clásico (carga en 0ms sin fetch file://)
  const healthPath = path.join(ROOT, 'data/health.json');
  if (fs.existsSync(healthPath)) {
    const healthJson = fs.readFileSync(healthPath, 'utf8').trim();
    fs.writeFileSync(path.join(OUT_TIZEN, 'js/health-inline.js'), `window.__NEXORA_HEALTH__ = ${healthJson};\n`);
  }

  // 4. Descargar hls.min.js local en el .wgt para arranque instantáneo sin esperar CDN
  let hasLocalHls = false;
  try {
    const res = await fetch('https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js');
    if (res.ok) {
      fs.writeFileSync(path.join(OUT_TIZEN, 'js/hls.min.js'), await res.text());
      hasLocalHls = true;
    }
  } catch (_) {}

  // 5. Parchear dist-tizen/index.html: quitar ?v=... en file://, usar hls local, health inline, bundle clásico y tizen-keys
  const htmlPath = path.join(OUT_TIZEN, 'index.html');
  let html = fs.readFileSync(htmlPath, 'utf8');
  html = html.replace(/href="css\/styles\.css(?:\?[^"]*)?"/, 'href="css/styles.css"');
  if (hasLocalHls) {
    html = html.replace(
      /<script\s+src="https:\/\/cdn\.jsdelivr\.net\/npm\/hls\.js@[^"]+"\s+defer><\/script>/,
      '<script src="js/hls.min.js" defer></script>'
    );
  }
  html = html.replace(
    /<script\s+type="module"\s+src="js\/app\.js(?:\?[^"]*)?"><\/script>/,
    [
      '<script src="js/health-inline.js" defer></script>',
      '  <script src="js/nexoratv-bundle.js" defer></script>',
      '  <script src="js/tizen-keys.js" defer></script>',
    ].join('\n')
  );
  fs.writeFileSync(htmlPath, html);

  // 6. Copiar manifiesto e ícono de Tizen
  copyRecursive(path.join(ROOT, 'tizen/config.xml'), path.join(OUT_TIZEN, 'config.xml'));
  if (fs.existsSync(path.join(ROOT, 'tizen/icon.png'))) {
    copyRecursive(path.join(ROOT, 'tizen/icon.png'), path.join(OUT_TIZEN, 'icon.png'));
  }

  // 7. Generar paquete WGT (listo para firmar con tizen package -t wgt -s <PERFIL>) y bundle web .zip
  const wgtPath = path.join(OUT_RELEASES, 'nexoratv-tizen-unsigned.wgt');
  const webZipPath = path.join(OUT_RELEASES, 'nexoratv-web.zip');
  fs.rmSync(wgtPath, { force: true });
  fs.rmSync(webZipPath, { force: true });

  execSync(`zip -qr "${wgtPath}" .`, { cwd: OUT_TIZEN });
  execSync(`zip -qr "${webZipPath}" index.html manifest.webmanifest sw.js css js assets data`, { cwd: ROOT });

  console.log('Generado:', wgtPath, hasLocalHls ? '(con hls.min.js local + bundle IIFE)' : '(bundle IIFE)');
  console.log('Generado:', webZipPath);
}

main();
