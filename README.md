# Архив Копателя

Windows desktop application.

## Build
The Windows installer is built by GitHub Actions with Electron Builder:
- workflow: `.github/workflows/build-windows.yml`
- entry point: `main.js`
- desktop interface: `club/index.html`
- preload bridge: `preload.js`

The desktop build includes the local Ollama integration for satellite image analysis and archival research. The public club website runs in a browser and cannot access a user's local Ollama process.

## Local AI requirements
1. Install Ollama for Windows.
2. Run `ollama pull qwen2.5vl:3b`.
3. Start Ollama and open the desktop app.
4. Use **Проверить локальный ИИ** to confirm availability.

Internet access is used only to query public catalogues. Model inference runs on the user's computer.
