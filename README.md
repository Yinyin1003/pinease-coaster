# 青松纪念杯垫 WebAR

实体纪念杯垫 + 手机扫码 WebAR（MindAR）。旋转杯垫按累计转角切换轻量活动卡；活动列表来自 `data/events.json`，图案 / `.mind` 一次定稿。

## 本地

```bash
npm start          # http://localhost:4173
# 真机 AR：index.html
# 电脑预览切卡：demo.html
```

## 编译识别文件

定稿 `assets/coaster-marker.png`（或 `print/coaster-face-2048.png`）后：

```bash
npm run compile-mind   # → assets/targets.mind
```

印刷用 `print/coaster-face-2048.png`；背面二维码指向部署后的站点根 URL。

## 活动数据

`data/events.json` schema：

```json
{
  "updatedAt": "ISO-8601",
  "events": [
    {
      "id": "023",
      "number": 23,
      "title": "...",
      "date": "YYYY-MM-DD",
      "venue": "...",
      "cover": "https://...",
      "url": "https://pinease.us/..."
    }
  ]
}
```

新官网可提供同 schema 的 feed；在页面里设 `window.PINEASE_EVENTS_URL`，失败时回退本地 JSON。

## 部署

Vercel 静态项目即可（已含 `vercel.json` CORS / 缓存头）。
