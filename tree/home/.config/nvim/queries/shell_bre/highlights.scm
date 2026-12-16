; inherits: shell_ere

["(" ")" "(?" "(?:" "(?<" "(?P<" "(?P=" ">" "|" (flags)
 (one_or_more) (optional) (count_quantifier)] @string
((identity_escape) @keyword.conditional (#any-of? @keyword.conditional "\\(" "\\)" "\\|"))
((identity_escape) @number (#any-of? @number "\\+" "\\?" "\\{" "\\}"))
((term
   (identity_escape) @_open
   . (pattern_character)+ @number
   . (identity_escape) @_close)
 (#eq? @_open "\\{")
 (#eq? @_close "\\}")
 (#lua-match? @number "^[0-9,]$"))
