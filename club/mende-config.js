// Локальная схема работает в нативных приложениях: Android WebView и Electron.
 // В обычном браузере SQLite-файл недоступен, поэтому сайт не подменяет слой пустыми тайлами.
 window.TVER_MENDE_DOWNLOAD_URL = 'https://huggingface.co/datasets/Vik123456789777/arhiv-kopatelya-maps/resolve/main/mende-tver.sqlitedb?download=true';
 window.TVER_MENDE_TILE_URL = (window.ArhivMapsAndroid || window.ArhivMapsDesktop)
   ? 'mende://tiles/{z}/{x}/{y}.jpg'
   : '';

window.DON_1865_DOWNLOAD_URL = 'https://huggingface.co/datasets/Vik123456789777/arhiv-kopatelya-maps/resolve/main/voysko-donskoe-1865%20%283%29.sqlitedb?download=true';
