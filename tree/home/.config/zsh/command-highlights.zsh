# FSH 的 grep chroma 只检查第一个非选项参数，会把 -F 的字面量也当成正则。
unset 'FAST_HIGHLIGHT[chroma-grep]' 'FAST_HIGHLIGHT[chroma-egrep]' 'FAST_HIGHLIGHT[chroma-fgrep]'

typeset -gA _command_colors=(
    option '#4fd6be' option.value '#ff966c' subcommand '#c099ff' glob '#c099ff'
    git.remote '#65bcff' git.ref '#ff966c' string.special.path '#65bcff'
    regex.anchor '#ff966c' regex.quantifier '#ff966c' regex.name '#ffc777'
    regex.group '#c099ff' regex.alternation '#c099ff' regex.class '#4fd6be'
    regex.class.escape '#65bcff' regex.escape '#89ddff'
    string '#c3e88d' string.escape '#c099ff' string.regexp '#b4f9f8'
    keyword '#fca7ea' keyword.import '#86e1fc' keyword.function '#c099ff'
    keyword.conditional '#c099ff' keyword.repeat '#c099ff' keyword.return '#fca7ea'
    function '#82aaff' function.call '#82aaff' function.method '#82aaff'
    function.method.call '#82aaff' function.builtin '#65bcff' constructor '#c099ff'
    variable '#c8d3f5' variable.member '#4fd6be' variable.parameter '#ffc777'
    variable.builtin '#ff757f' variable.builtin.bash '#ff757f'
    property '#4fd6be' module '#86e1fc' type '#65bcff' number '#ff966c'
    tag '#65bcff' attribute '#86e1fc' type.builtin '#589ed7' function.macro '#86e1fc'
    string.special '#b4f9f8' escape '#c099ff' comment.documentation '#636da6' label '#82aaff'
    constant '#ff966c' constant.builtin '#65bcff' boolean '#ff966c'
    operator '#89ddff' punctuation.special '#89ddff' punctuation.delimiter '#89ddff'
    punctuation.bracket '#828bb8' comment '#636da6'
)

typeset -g _command_highlight_fd _command_highlight_request _command_highlight_frame
typeset -g _command_highlight_cached
typeset -ga _command_highlight_ranges

_command_highlight_write_rest() {
    local -a reply
    local -i offset=$2 written
    while zselect -w $_command_highlight_fd; do
        syswrite -o $_command_highlight_fd -c written "${1:$offset}" && return
        (( written > 0 )) || return 1
        (( offset += written ))
    done
}

_command_highlight_send() {
    local REPLY
    if [[ -z $_command_highlight_fd ]]; then
        # 等 stty 关闭回显和行编辑后再发送首帧。
        zpty -b shell-highlight 'stty raw -echo && print ready && exec "$HOME/.local/bin/shell-highlight" zsh' || return
        _command_highlight_fd=$REPLY
        _command_highlight_request=ready
        zle -F -w $REPLY _command_highlight_receive
        return
    fi

    _command_highlight_request=$1
    setopt localoptions nomultibyte
    local data=$2$'\0'
    local -i offset
    if ! syswrite -o $_command_highlight_fd -c offset "$data"; then
        # syswrite 按字节计数。只有长粘贴需要后台续写，外层子 shell 保留用户的 $!。
        ( _command_highlight_write_rest "$data" $offset &! )
    fi
}

_command_highlight_receive() {
    emulate -L zsh
    local chunk
    if ! sysread -i $1 -s 65536 chunk; then
        zle -F $1
        zpty -d shell-highlight
        _command_highlight_fd='' _command_highlight_request='' _command_highlight_frame=''
        return 0
    fi
    _command_highlight_frame+=$chunk
    [[ $_command_highlight_frame == *$'\n' ]] || return 0

    # 一次只发一帧。收到完整回复后直接检查当前 BUFFER，跳过期间的中间输入。
    local request=$_command_highlight_request result=${_command_highlight_frame%$'\n'}
    _command_highlight_request='' _command_highlight_frame=''
    _command_highlights "$request" "$result"
}

_command_highlight_cache() {
    local part color
    local -a fields errors
    local -i start end
    _command_highlight_cached=$1
    _command_highlight_ranges=()
    # 保留 FSH 对未知命令、无效 Git 引用等已有的错误提示。
    errors=("${(@M)region_highlight:#* fg=red*}")
    for part in ${(s:;:)2}; do
        fields=(${=part})
        color=${_command_colors[$fields[3]]}
        start=$(( fields[1] - ${#PREBUFFER} ))
        end=$(( fields[2] - ${#PREBUFFER} ))
        (( end > 0 )) && [[ -n $color ]] || continue
        if [[ $fields[3] == (git.*|subcommand|option|function.call|string.special.path) &&
              -n ${errors[(r)$start $end fg=red*]} ]]; then
            continue
        fi
        _command_highlight_ranges+=("$(( start < 0 ? 0 : start )) $end fg=$color memo=shell-highlight")
    done
}

_command_highlights() {
    emulate -L zsh
    local input=$PREBUFFER$BUFFER alias_rg=0
    region_highlight=("${(@)region_highlight:#*memo=shell-highlight}")
    (( PENDING || REGION_ACTIVE || ISEARCHMATCH_ACTIVE )) && return 0
    [[ $input = *[[:space:]]* && $input != *$'\0'* ]] || return 0

    [[ ${aliases[grep]-} == rg ]] && alias_rg=1
    local key=${#PREBUFFER}:$alias_rg$input
    if [[ $key == "$1" ]]; then
        _command_highlight_cache "$key" "$2"
    elif [[ $key != "$_command_highlight_cached" ]]; then
        if [[ $1 != finish && -z $_command_highlight_request ]]; then
            _command_highlight_send "$key" "$alias_rg$input"
        fi
        return 0
    fi
    region_highlight+=("${_command_highlight_ranges[@]}")
    [[ $key == "$1" ]] && zle -R
    return 0
}

_command_highlight_finish() {
    _command_highlights finish
    _command_highlight_cached='' _command_highlight_ranges=()
    # 下一次进入 ZLE 时仍需读完旧帧。
    [[ -z $_command_highlight_request ]] || _command_highlight_request=discard
}

zle -N _command_highlight_receive
autoload -Uz add-zle-hook-widget
add-zle-hook-widget line-pre-redraw _command_highlights
add-zle-hook-widget line-finish _command_highlight_finish
