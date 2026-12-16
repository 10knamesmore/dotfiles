; inherits: shell_ere

(character_class_escape) @type
[(boundary_assertion) (non_boundary_assertion)] @number
((identity_escape) @number (#any-of? @number "\\A" "\\z" "\\Z"))
(group_name) @variable.parameter
(lookaround_assertion ["=" "!"] @keyword.conditional)
(inline_flags_group ["-" ":"] @keyword.conditional)
