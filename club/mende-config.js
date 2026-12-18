// Локальная схема работает в нативных приложениях: Android WebView и Electron.
// В обычном браузере локальная SQLite-база недоступна, поэтому сайт не подменяет слой пустыми тайлами.
window.TVER_MENDE_TILE_URL = (window.ArhivMapsAndroid || window.ArhivMapsDesktop)
  ? 'mende://tiles/{z}/{x}/{y}.jpg'
  : '';
