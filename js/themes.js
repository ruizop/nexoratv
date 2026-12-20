// Módulo de Temas en Vivo desde plugins de categoría "themes" de kinotvapp/kino-plugins
// Lee kino-plugin.json de cualquier tema comunitario y aplica su paleta en tiempo real a nexoratv.

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const CUSTOM_THEME_VARS = ['--bg', '--bg-elev', '--surface', '--surface-hi', '--accent', '--accent-text', '--text', '--muted'];

function safeHex(val, fallback) {
  return typeof val === 'string' && HEX_RE.test(val.trim()) ? val.trim() : fallback;
}

export async function fetchThemeFromPluginRepo(address) {
  const url = `https://raw.githubusercontent.com/${address}/HEAD/kino-plugin.json`;
  const res = await fetch(url, { mode: 'cors' });
  if (!res.ok) throw new Error(`No se pudo leer el tema (${res.status})`);
  const manifest = await res.json();

  // Soporta appThemes[0] o manifest.theme
  const appTheme = Array.isArray(manifest.appThemes) && manifest.appThemes[0] ? manifest.appThemes[0] : null;
  const variant = appTheme?.variants?.[0] || appTheme || manifest.theme || null;
  const colors = variant?.colors || variant || null;

  if (!colors || typeof colors !== 'object') {
    throw new Error('Este plugin no trae paleta de colores compatible.');
  }

  return {
    id: manifest.id || address,
    name: manifest.name || address,
    address,
    colors: {
      accent: safeHex(colors.accent, '#e50914'),
      onAccent: safeHex(colors.onAccent, '#ffffff'),
      background: safeHex(colors.background, '#080a0f'),
      surface: safeHex(colors.surface, '#151a27'),
      surfaceHigh: safeHex(colors.surfaceHigh || colors.highlight, '#1d2436'),
      textPrimary: safeHex(colors.textPrimary, '#f3f6fc'),
      textSecondary: safeHex(colors.textSecondary, '#93a1ba'),
    },
  };
}

export function applyCustomPluginTheme(themeObj) {
  const root = document.documentElement;
  if (!themeObj || !themeObj.colors) {
    clearCustomPluginTheme();
    return;
  }
  const c = themeObj.colors;
  root.style.setProperty('--bg', c.background);
  root.style.setProperty('--bg-elev', c.surface);
  root.style.setProperty('--surface', c.surface);
  root.style.setProperty('--surface-hi', c.surfaceHigh);
  root.style.setProperty('--accent', c.accent);
  root.style.setProperty('--accent-text', c.onAccent);
  root.style.setProperty('--text', c.textPrimary);
  root.style.setProperty('--muted', c.textSecondary);
  root.dataset.customTheme = themeObj.name || themeObj.id;
}

export function clearCustomPluginTheme() {
  const root = document.documentElement;
  for (const v of CUSTOM_THEME_VARS) root.style.removeProperty(v);
  delete root.dataset.customTheme;
}
