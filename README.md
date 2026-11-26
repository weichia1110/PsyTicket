# PsyTicket
# PsyBot

PsyBot 是使用 discord.js v14 的 Discord bot，包含客服單、加入歡迎卡片與語音音樂播放。

## 設定

1. 安裝 Node.js 18 或更新版本，執行 `npm install`。
2. 建立 `.env` 並設定 `DISCORD_TOKEN`。若要支援 Spotify 網址，另外設定 `SPOTIFY_CLIENT_ID` 與 `SPOTIFY_CLIENT_SECRET`（在 Spotify Developer Dashboard 建立應用程式取得）。
3. 在 Discord Developer Portal 的 Bot 頁面啟用 **Server Members Intent**，並邀請 bot 時授予檢視頻道、發送訊息、嵌入連結、連線及說話權限。客服單功能另需管理頻道權限。
4. 啟動：`npm start`。bot 會在加入的每個伺服器註冊斜線指令。

歡迎設定保存在 `data/guild-settings.json`，部署時請保留此檔案以免設定遺失。若要使用音樂播放，執行環境需可連線至 YouTube；Spotify 連結的曲目會透過 Spotify API 取得資訊，再搜尋 YouTube 音訊來源播放。Spotify 服務仍須符合其開發者條款。

## 指令

- `/setup-ticket`：在目前頻道建立客服單面板（管理員）。
- `/welcomeset 頻道 訊息 [gif圖片網址]`：設定加入歡迎卡片（需管理伺服器權限）。訊息可使用 `{user}`、`{username}`、`{server}`、`{count}`。
- `/music 網址`：播放 YouTube 影片／播放清單或 Spotify 曲目／專輯／播放清單。使用者需先加入語音頻道。
- `/leave`：停止播放、清空佇列並離開語音頻道。

音訊相依套件使用 `@discordjs/voice` 與 `play-dl`。部分主機環境可能還需要安裝 FFmpeg 與支援的 Opus 編碼器。
