function App({ width, cwd }) {
  const dir = cwd + "/pi/src/extensions/tui/visualize/src/diagram/";
  const sites = [
    ["dag", "layeredDiagram", 131],
    ["erd", "layeredDiagram", 188],
    ["erd", "layeredDiagram", 199],
    ["layeredDiagram", "drawWires", 291],
    ["infra", "drawWires", 384],
  ];
  const labels = { dag: "Dag", erd: "Erd", infra: "InfraMap", layeredDiagram: "分层布局", drawWires: "drawWires" };
  const sections = [
    { id: "layeredDiagram", title: "谁调用分层布局？", file: "layeredDiagram", line: 340 },
    { id: "drawWires", title: "谁调用画线函数？", file: "wires", line: 61 },
  ];
  const loc = useNvimLocation();
  const [follow, setFollow] = React.useState(false);
  const path = (file) => dir + file + ".ts";
  const hit = (file, line) => {
    if (path(file) !== loc?.path || loc.modified) {
      return false;
    }
    const anchor = loc.selection?.anchor ?? loc.line;
    return Math.min(loc.line, anchor) <= line && line <= Math.max(loc.line, anchor);
  };
  const selected =
    sites.find(([file, , line]) => hit(file, line))?.[1] ?? sections.find((s) => hit(s.file, s.line))?.id;
  const related = sections.filter(
    (s) => path(s.file) === loc?.path || sites.some(([file, target]) => target === s.id && path(file) === loc?.path),
  );
  const focus = selected ?? (related.length === 1 ? related[0].id : undefined);
  const wide = width >= 72;

  function section(s, i) {
    const rows = sites.filter(([, target]) => target === s.id);
    const callers = [...new Set(rows.map(([file]) => file))];
    const firstLine = (id) => rows.find((r) => r[0] === id)[2];
    const graph = (
      <Dag
        direction="LR"
        nodes={[...callers, s.id].map((id) => (
          <DagNode key={id} id={id} label={labels[id]} />
        ))}
        edges={callers.map((id) => [id, s.id])}
        edgeColors={callers.map((id) =>
          rows.some(([file, , line]) => file === id && hit(file, line)) ? "success" : "accent",
        )}
        links={[
          ...callers.map((id) => <FileLink key={id} target={id} path={path(id)} line={firstLine(id)} />),
          <FileLink key={s.id} target={s.id} path={path(s.file)} line={s.line} />,
        ]}
      />
    );
    return (
      <Frame
        key={s.id}
        id={s.id}
        title={s.title}
        x={wide ? i * 49 : 0}
        y={wide ? 0 : i * 17}
        w={47}
        h={15}
        active={selected ? selected === s.id : related.includes(s)}
      >
        <Level>
          {callers.map((id) => (
            <Text key={id}>
              <FileLink path={path(id)} line={firstLine(id)}>
                {labels[id]}
              </FileLink>
              {` · ${rows.filter((r) => r[0] === id).length} 处`}
            </Text>
          ))}
          <Text variant="muted">↓ 直接调用</Text>
          <Text>
            <FileLink path={path(s.file)} line={s.line}>
              {labels[s.id]}
            </FileLink>
          </Text>
        </Level>
        <Level minWidth={34} minHeight={11}>
          {graph}
        </Level>
        <Level minWidth={36} minHeight={14}>
          {graph}
          {rows.map(([file, , line]) => (
            <Text key={file + line}>
              {hit(file, line) ? "▶ " : ""}
              <FileLink path={path(file)} line={line}>{`${file}.ts:${line}`}</FileLink>
            </Text>
          ))}
        </Level>
      </Frame>
    );
  }

  return (
    <Stack gap="xs">
      <Text variant="heading">Dag 和 Erd 共用布局，InfraMap 自行布局。三者共用 drawWires。</Text>
      <Text variant="muted">点标题放大，点名称跳转。箭头指向被调方。</Text>
      <Viewport height={17} follow={follow ? focus : undefined}>
        <Scene>{sections.map(section)}</Scene>
      </Viewport>
      {loc && <Checkbox label="跟随 Neovim" checked={follow} onChange={setFollow} />}
      {related.length > 0 && (
        <Text variant="muted">
          {loc.path.slice(dir.length)}
          {loc.modified ? " · 未保存，仅标记文件" : `:${loc.line}`}
        </Text>
      )}
    </Stack>
  );
}
