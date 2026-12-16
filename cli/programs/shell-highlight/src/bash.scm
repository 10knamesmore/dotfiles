(comment) @comment
((program . (comment) @keyword.directive) (#match? @keyword.directive "^#!"))
["(" ")" "{" "}" "[" "]" "[[" "]]" "((" "))"] @punctuation.bracket
[";" ";;" ";&" ";;&" "&"] @punctuation.delimiter
["|" "|&" "||" "&&" "!" "=" "+=" "=~" "==" "!=" ".." "<" ">" "<<"
 ">>" "<<<" "<<-" ">&" "<&" ">|" "&>" "&>>" "<&-" ">&-" (file_descriptor) (test_operator)] @operator
(binary_expression operator: _ @operator)
(unary_expression operator: _ @operator)
(postfix_expression operator: _ @operator)
["if" "then" "elif" "else" "fi" "case" "in" "esac"] @keyword.conditional
["for" "while" "do" "done" "until" "select"] @keyword.repeat
["declare" "local" "readonly" "typeset" "unset" "unsetenv"] @keyword
"export" @keyword.import
"function" @keyword.function
(function_definition name: (word) @function)

(command) @bash.command
(command_name (word) @function.call)
((command_name (word) @function.builtin)
 (#any-of? @function.builtin
   "." ":" "alias" "bg" "bind" "break" "builtin" "caller" "cd" "command" "compgen"
   "complete" "compopt" "continue" "coproc" "dirs" "disown" "echo" "enable" "eval"
   "exec" "exit" "false" "fc" "fg" "getopts" "hash" "help" "history" "jobs" "kill"
   "let" "logout" "mapfile" "popd" "printf" "pushd" "pwd" "read" "readarray" "return"
   "set" "shift" "shopt" "source" "suspend" "test" "time" "times" "trap" "true"
   "type" "typeset" "ulimit" "umask" "unalias" "wait"))
(concatenation (word) @string)
(command argument: [(word) @variable.parameter (concatenation (word) @variable.parameter)])
(declaration_command (word) @variable.parameter)
(unset_command (word) @variable.parameter)
(case_item value: (word) @variable.parameter)
(file_redirect (word) @string.special.path)
(herestring_redirect (word) @string)
(variable_assignment (word) @string)
[(string) (raw_string) (ansi_c_string) (heredoc_body)] @string
[(heredoc_start) (heredoc_end)] @label
[(regex) (extglob_pattern)] @string.regexp
(number) @number
(variable_name) @variable
(special_variable_name) @constant
((variable_name) @constant (#match? @constant "^[A-Z][A-Z_0-9]*$"))
((variable_name) @variable.builtin.bash
 (#any-of? @variable.builtin.bash "HOME" "PWD" "OLDPWD" "PATH" "SHELL" "BASH"
   "BASH_SOURCE" "BASH_VERSION" "BASH_REMATCH" "EUID" "UID" "IFS" "LINENO" "LANG"
   "RANDOM" "REPLY" "OPTARG" "OPTIND" "PIPESTATUS" "SECONDS" "TMPDIR" "PS1" "PS2" "_"))

(command_substitution "$(" @punctuation.special ")" @punctuation.special)
(process_substitution ["<(" ">("] @punctuation.special ")" @punctuation.special)
(arithmetic_expansion ["$((" "(("] @punctuation.special "))" @punctuation.special)
(simple_expansion "$" @punctuation.special) @none
(expansion "${" @punctuation.special "}" @punctuation.special) @none
(expansion operator: _ @punctuation.special)
