# zlmediakit-web
ZLMediaKit 的 Web 播放端，内部调用 [stream-decoder](https://github.com/amamibamihong/stream-decoder) 做纯软件解码兜底。
策略：浏览器原生硬解优先（`<video>`/MSE 直通），不支持时切换到 stream-decoder 的 WASM 纯软解回路（不转码、不依赖编码器）。
部署到 ZLMediaKit：本仓内容替换 ZLM 的 `www/webassist/` 目录即可（访问 `/webassist/`）。页面保留 ZLM 原版欢迎页结构（标题/背景/居中布局/videos 尺寸），并接入原版 `ZLMRTCClient.js` 的 WebRTC 播放（Endpoint），软解走 stream-decoder。

## 支持的流媒体类型
| 类型 | 入口 | 状态 | 说明 |
|---|---|---|---|
| MP4 点播 | `/media/test.mp4` `/media/test264.mp4` | 已支持 | 硬解直通 + 纯软解兜底，H.265/H.264 |
| HLS fMP4 | `/media/test_hls.m3u8` | 已支持 | init + fMP4 分片，硬解直通 + 纯软解兜底 |
| HTTP-FLV | `/media/test264.flv` `/media/test265.flv` | 已支持 | FLV 解封装（AVC 经典头 + Enhanced-RTMP hvc1），纯软解 |
| WS-FLV | `ws://<zlm>/live/test.flv` | 已支持 | WS 二进制分片汇聚后同 FLV 解封装解码 |
| HTTP-TS | `/media/test264.ts` `/media/test265.ts` | 已支持 | PAT/PMT 解析 + PES 提取，Annex-B 直通解码 |
| WS-TS | `ws://<zlm>/live/test.ts` | 已支持 | WS 二进制分片汇聚后同 TS 解封装解码 |
| HTTP-fMP4 | `/media/test264_fmp4.mp4` | 已支持 | fMP4 文件（moov+moof）经 MP4Box 解封装纯软解 |
| WS-fMP4 | `ws://<zlm>/live/test.mp4` | 已支持 | WS 汇聚后按 fMP4 解封装 |
| WebRTC (WHEP) | ZLM `/index/api/webrtc?app=&stream=&type=play` | 已支持协商 | WHEP `recvonly` 协商后原生轨播放；纯软解走同一流的 TS/FLV 转封装入口 |
| RTSP 转 TS/RTP | ZLM 拉 RTSP 后以 `http-ts/ws-ts` 播发 | 已支持 | 浏览器不能直连 RTSP，经 ZLM 转 TS/FLV 后纯软解 |

## 本地运行
静态文件直接部署即可，需要支持 `.wasm` MIME（application/wasm）；ZLM 静态服务器不识别 `.mjs` 时本仓已用经典脚本 `.js` 加载 MP4Box。
