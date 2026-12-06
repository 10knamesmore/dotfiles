# GeoPoint

用十进制度数表示位置：`lat` 纬度在 −90 到 90 之间，`lon` 经度在 −180 到 180 之间。`label` 在图内唯一。

放入：[GeoMap] 的 `points`。

- `label: string`
- `lat: number`
- `color?: string`
- `lon: number`
- `tone?: "good" | "warn" | "bad" | "info" | "neutral"`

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

[GeoMap]: GeoMap.md
