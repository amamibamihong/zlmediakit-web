# zlmediakit-web
`www/webassist` 的原版入口（取自 ZLMediaKit 上游引用的 `gitee.com/victor1002/zlm_webassist`，Docker 镜像里该目录为空需自行拉取原版放入），在原版页面上增加纯软件解码播放，由独立库 [stream-decoder](https://github.com/amamibamihong/stream-decoder) 提供（不转码、不依赖编码器、不用 FFmpeg）。
部署到 ZLMediaKit：本仓内容放入 ZLM 的 `www/webassist/` 目录（访问 `/webassist/`）。

## 支持的流媒体类型（原版页面内，同一 url 输入框）
| 类型 | 入口 | 状态 | 说明 |
|---|---|---|---|
| WebRTC 测试/播放 | 原版 `ZLMRTCClient.Endpoint` | 原版保留 | 需浏览器支持 WebRTC；摄像头/麦克风要求安全上下文（https 或 localhost），纯播放（recvOnly）可用 http |
| MP4 点播 | `media/test.mp4` | 软解已支持 | 解码模式选「纯软解」 |
| HLS fMP4 | `media/test_hls.m3u8` | 软解已支持 | init + fMP4 分片 |
| HTTP-FLV | `media/test264.flv` `media/test265.flv` | 软解已支持 | AVC 经典头 + Enhanced-RTMP hvc1 |
| WS-FLV | `ws://<zlm>/live/test.flv` | 软解已支持 | WS 分片汇聚后同 FLV 解封装 |
| HTTP-TS | `media/test264.ts` `media/test265.ts` | 软解已支持 | PAT/PMT + PES 提取 |
| WS-TS | `ws://<zlm>/live/test.ts` | 软解已支持 | WS 分片汇聚后同 TS 解封装 |
| HTTP-fMP4 | `media/test264_fmp4.mp4` | 软解已支持 | moov+moof 经 MP4Box |
| WS-fMP4 | `ws://<zlm>/live/test.mp4` | 软解已支持 | WS 汇聚后按 fMP4 解封装 |
| RTSP 转 TS/RTP | ZLM 拉 RTSP 后以 http-ts/ws-ts 播发 | 已支持 | 浏览器不能直连 RTSP，经 ZLM 转封装后纯软解 |

## 解码模式
原版「WebRTC测试」页新增「解码模式」：自动(硬解优先) / 硬解 / 纯软解。WebRTC 地址走原版协商；TS/FLV/HLS/fMP4/MP4 地址在纯软解模式下走 stream-decoder。
