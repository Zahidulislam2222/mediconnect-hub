// The video library (Amazon Chime SDK) expects Node's "global". Imported first by main.tsx; an inline script in
// index.html did this before, but the site's security policy blocks inline scripts.
(window as unknown as { global: Window }).global = window;
