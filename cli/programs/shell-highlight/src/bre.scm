["(" ")" "(?" "(?:" "(?<" "(?P<" "(?P=" ">" "|" (flags)
 (one_or_more) (optional) (count_quantifier)] @string
((identity_escape) @regex.group (#any-of? @regex.group "\\(" "\\)"))
((identity_escape) @regex.alternation (#eq? @regex.alternation "\\|"))
((identity_escape) @regex.quantifier (#any-of? @regex.quantifier "\\+" "\\?" "\\{" "\\}"))
((term
   (identity_escape) @_open
   . (pattern_character)+ @regex.quantifier
   . (identity_escape) @_close)
 (#eq? @_open "\\{")
 (#eq? @_close "\\}")
 (#match? @regex.quantifier "^[0-9,]$"))
