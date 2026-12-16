; extends

((command argument: (_) @injection.content)
 (#shell-part? @injection.content "language")
 (#shell-inject! @injection.content))

([(heredoc_body) (ERROR)] @injection.content
 (#shell-part? @injection.content "language")
 (#shell-inject! @injection.content))
