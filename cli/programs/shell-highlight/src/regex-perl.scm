(character_class_escape) @regex.class.escape
[(boundary_assertion) (non_boundary_assertion)] @regex.anchor
((identity_escape) @regex.anchor (#any-of? @regex.anchor "\\A" "\\z" "\\Z"))
(group_name) @regex.name
(lookaround_assertion ["=" "!"] @regex.group)
(inline_flags_group ["-" ":"] @regex.group)
