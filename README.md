# nexoratv

Aplicación web liviana de **TV en Vivo, Películas, Series y Listas M3U**, diseñada para ser tan simple e inmediata de usar como un TV Box (estilo MagisTV / XuperTV): abrir y ver, sin registros ni pasos de compilación.

## Qué incluye

- **TV en Vivo inmediata** con vista dividida (lista numerada de canales + reproductor HLS integrado), categorías rápidas, favoritos, pantalla completa (`F`) y zapping con teclado / control remoto (`↑` / `↓`).
- **Listas M3U listas y personalizables**: señales abiertas de Chile y Español precargadas, además de botón **+ Lista M3U** para pegar URLs, subir archivos `.m3u` o pegar texto `#EXTM3U`.
- **Películas, Series y Animación** desde Internet Archive (`archive.org`), con resolución automática del mejor archivo MP4/WebM, subtítulos VTT, selector de capítulos y guardado automático de progreso (*Continuar viendo*).
- **Poster Pro**: mejora automática de pósters con notas IMDb / Rotten Tomatoes (OpenPosterDB / RatingPosterDB).
- **Directorio de Listas y Plugins**: sincronizado en vivo con `kinotvapp/kino-plugins` más configuración para servidor propio (`kino-plugin-own-server`).
- **Proxy ligero (`/api/proxy`)** listo para Vercel que resuelve CORS y `User-Agent` en listas M3U y streams HLS.

## Ejecutar en local

No necesita `npm install` ni build:

```bash
npx serve .
```

O desplegar directamente en **Vercel** (habilita automáticamente `/api/proxy`) o **GitHub Pages** (modo 100% estático).

## Licencia

Distribuido bajo licencia **Apache-2.0**. Consulta [NOTICE](NOTICE) para las atribuciones de los proyectos base de código abierto.
