#!/bin/sh
# 修复「删除时提示 Permission denied」的问题。
#
# 背景：飞牛共享目录中的文件常被设为 0005（属主与属组均无写权限，仅 other 可读）。
# 应用以包用户 fnphotowall 运行，不在属主位，只能读到 other 的 r-x，因此无法删除。
# 实测：应用进程实际以 gid 977（fnphotowall 组）运行，并不带 AppUsers 附加组，
# 因此属组必须设为 fnphotowall，设成 AppUsers 对应用无效。
# 另注意：chgrp 会把组权限位清零，必须在之后补 chmod。
#
# 用法（在 NAS 上以 root 执行）：
#   sudo sh repair-permissions.sh /vol2/1000/片
#
# 只修改属组与权限位，不改属主，不读取也不改动文件内容。

set -e

TARGET="$1"
GROUP="fnphotowall"

if [ -z "$TARGET" ]; then
    echo "用法: $0 <相册目录>"
    echo "示例: $0 /vol2/1000/片"
    exit 1
fi

if [ "$(id -u)" -ne 0 ]; then
    echo "需要 root 权限，请用 sudo 执行。"
    exit 1
fi

if [ ! -d "$TARGET" ]; then
    echo "目录不存在: $TARGET"
    exit 1
fi

if ! getent group "$GROUP" >/dev/null 2>&1; then
    echo "系统里没有 $GROUP 组，无法继续。"
    exit 1
fi

echo "开始处理: $TARGET"
START=$(date +%s)

# 先改属组（含根目录），再分别设置目录与文件的权限位
find "$TARGET" -exec chgrp "$GROUP" {} +
find "$TARGET" -type d -exec chmod 0775 {} +
find "$TARGET" -type f -exec chmod 0664 {} +
chgrp "$GROUP" "$TARGET"
chmod 0775 "$TARGET"

END=$(date +%s)
COUNT=$(find "$TARGET" | wc -l)

echo "完成：共 $COUNT 项，耗时 $((END - START)) 秒"
echo
echo "目录权限示例："
find "$TARGET" -maxdepth 1 -type d | head -5 | while read -r p; do
    stat -c '  %a  %U:%G  %n' "$p"
done
echo
echo "验证：以应用身份检查写权限"
if command -v sudo >/dev/null 2>&1; then
    sudo -u fnphotowall sh -c "test -w \"$TARGET\" && echo '  fnphotowall 对目标目录可写：是'" \
        || echo "  fnphotowall 对目标目录可写：否（请检查 $GROUP 组成员）"
fi
