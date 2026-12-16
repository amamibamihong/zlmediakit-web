# zlmediakit-web
ZLMediaKit 的 Web 播放端，内部调用独立库 [stream-decoder](https://github.com/amamibamihong/stream-decoder) 做纯软件解码兜底。
策略：浏览器原生硬解优先（<video>/MSE 直通），不支持时切换到 stream-decoder 的 WASM 纯软解回路（不转码、不依赖编码器）。
## 支持的流媒体类型（逐项落地中）
| 类型 | 入口 | 状态 |
|---|---|---|
| MP4 点播 | `/media/test.mp4` | 已支持（硬解直通 + 纯软解兜底，H.265/H.264） |
| HLS fMP4 | `/media/test_hls.m3u8` | 已支持（硬解直通 + 纯软解兜底） |
| HTTP-FLV / WS-FLV | 待接入 | 规划中 |
| HTTP-TS / WS-TS | 待接入 | 规划中 |
| HTTP-fMP4 / WS-fMP4 | 待接入 | 规划中 |
| WebRTC (WHEP) | 待接入 | 规划中 |
| RTSP 转 TS/RTP | 待接入 | 规划中 |
## 本地运行
静态文件直接部署即可，需要支持 `.wasm` MIME（application/wasm）。
