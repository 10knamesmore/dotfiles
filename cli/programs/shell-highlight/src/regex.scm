[(pattern) (ERROR)] @string
[(start_assertion) (end_assertion)] @regex.anchor
[(zero_or_more) (one_or_more) (optional) (count_quantifier)] @regex.quantifier
["(" ")" "(?" "(?:" "(?<" "(?P<" "(?P=" ">" (flags)] @regex.group
"|" @regex.alternation
[(character_class) (posix_character_class)] @regex.class
(any_character) @regex.class.escape
[(identity_escape) (control_escape) (control_letter_escape) (decimal_escape)
 (character_class_escape) (boundary_assertion) (non_boundary_assertion)] @regex.escape
