# GeoMap

在离线世界地图上标点，视图根据点的位置缩放。`links` 每项为两个点的 `label`，在图上以虚线相连。

- `points: Array<GeoPoint>`（1–100 项）
- `links?: Array<Array<string>>`（0–60 项）
- `title?: string`
- `tooltips?: Array<Tooltip>`

可搭配：[GeoPoint]、[Tooltip]。

`Tooltip.target`：点用 `label`，连线用 `起点标签>终点标签`。

```visualize
function App({ width }) {
  return (
    <GeoMap
      points={[
        <GeoPoint label="北京" lat={39.9} lon={116.4} />,
        <GeoPoint label="上海" lat={31.2} lon={121.5} />,
      ]}
      links={[["北京", "上海"]]}
    />
  );
}
```

[GeoPoint]: GeoPoint.md
[Tooltip]: Tooltip.md
