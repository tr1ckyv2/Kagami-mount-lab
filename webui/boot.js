// Manager WebUI pages only launch the native viewer; index.html handles that
// and marks this page as a viewer when the app is allowed to run here.
if (window.__kagamiNativeViewer) import('./index.js');
