["import" "export" "from" "as"] @keyword.import
["if" "else" "switch" "case" "default"] @keyword.conditional
["for" "while" "do" "break" "continue"] @keyword.repeat
["try" "catch" "finally" "throw"] @keyword.exception
"function" @keyword.function
(formal_parameters (identifier) @variable.parameter)
(arrow_function parameter: (identifier) @variable.parameter)
(escape_sequence) @string.escape
(regex) @string.regexp
(template_substitution "${" @punctuation.special "}" @punctuation.special) @none
