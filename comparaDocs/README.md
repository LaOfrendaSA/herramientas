# Comparador de documentos legales · La Ofrenda

Compara dos documentos (PDF, Word .docx, Word 97-2003 .doc o RTF) palabra por palabra y señala lo agregado, eliminado o modificado. Lee también el texto que está dentro de imágenes y páginas escaneadas (OCR en español).

## Privacidad

Todo el procesamiento ocurre en el navegador de quien usa la herramienta:

- No hay servidor ni base de datos. GitHub Pages solo entrega los archivos de la página; los documentos que se comparan **nunca se suben**.
- Todas las librerías, el motor de OCR, el modelo de español y las fuentes están en este repositorio. La página no llama a ningún dominio externo.
- `index.html` incluye una política de seguridad (Content-Security-Policy) que **impide al navegador conectarse a otros dominios**. Aunque alguien modificara el código, el navegador bloquearía cualquier envío de datos fuera del sitio.
- Al cerrar o recargar la pestaña no queda nada guardado.

## Publicar en GitHub Pages

1. En GitHub, cree un repositorio nuevo (por ejemplo `comparador-documentos`).
2. Haga clic en **Add file → Upload files** y arrastre **todo el contenido** de esta carpeta: `index.html`, `README.md` y las carpetas `css`, `js`, `fonts`, `img`, `vendor` y `offline`. Debe quedar `index.html` en la raíz del repositorio, no dentro de otra carpeta.
3. Pulse **Commit changes**.
4. Vaya a **Settings → Pages**. En *Source* elija **Deploy from a branch**, rama **main**, carpeta **/ (root)**, y pulse **Save**.
5. Espere uno o dos minutos. La dirección aparecerá en esa misma pantalla, con la forma `https://SU-USUARIO.github.io/comparador-documentos/`.

> En el plan gratuito de GitHub, Pages solo funciona con repositorios **públicos**. Eso hace público el código de la herramienta, no los documentos: estos nunca llegan a GitHub. Con GitHub Team o Enterprise puede restringir el acceso a la página.

Con Git desde la terminal:

```bash
git init
git add .
git commit -m "Comparador de documentos"
git branch -M main
git remote add origin https://github.com/SU-USUARIO/comparador-documentos.git
git push -u origin main
```

## Logo

Copie el archivo oficial `LogoLaOfrenda_Blanco.png` dentro de la carpeta `img/`. La página lo muestra automáticamente en el encabezado.

## Uso sin internet

- **Versión publicada** (`index.html` en GitHub Pages): es la recomendada. Funciona en Chrome, Edge y Firefox recientes, incluido el OCR.
- **Abrir `index.html` con doble clic**: compara el texto, pero el navegador bloquea el OCR en archivos locales. La herramienta lo avisa en pantalla.
- **`offline/comparador-documentos.html`**: un solo archivo con todo incluido, OCR también. Sirve para copiarlo a un equipo y abrirlo con doble clic sin conexión.
- **Servidor local**: si prefiere no publicar nada, en esta carpeta ejecute `python -m http.server 8000` y abra `http://localhost:8000`.

No abra los archivos desde la vista previa de Outlook, Teams, Drive o el visor de GitHub: esas vistas no ejecutan la herramienta. Descárguelos o use la dirección de GitHub Pages.

## Estructura

```
index.html          Página principal
css/app.css         Estilos (identidad La Ofrenda)
js/app.js           Lectura de documentos, OCR y comparación
fonts/              Nunito y Nunito Sans
img/                Logo oficial (agregar)
vendor/             Librerías de terceros (ver THIRD_PARTY.md)
offline/            Versión de un solo archivo para uso sin conexión
```
