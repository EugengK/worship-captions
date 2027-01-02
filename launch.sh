#!/usr/bin/env bash
# 바탕화면 "예배 시작" 아이콘이 부르는 스크립트 (직접 실행해도 됩니다).
# 키노트로 발표할지, 우리 예배 발표기로 발표할지 묻고 start-mac.sh를 시작합니다.
#
#   bash launch.sh phone          # 휴대폰 마이크
#   bash launch.sh mac            # 맥에 꽂은 마이크
#   bash launch.sh keynote-test   # 묻지 않고 키노트 자막 시험
#
# 이 파일은 git pull로 함께 새로워지므로, 내용이 바뀌어도 바탕화면 아이콘을 다시 만들 필요가 없습니다.
set -euo pipefail
cd "$(dirname "$0")"
MIC="${1:-phone}"
FILES="$HOME/Desktop/이번주 예배"

if [ "$MIC" = "keynote-test" ]; then
  exec bash start-mac.sh keynote-test
fi

# 1) 무엇으로 발표하나 (지난번에 고른 것을 기억합니다)
LAST="$(cat .last-show 2>/dev/null || true)"
case "$LAST" in 1|2) ;; *) LAST="${2:-2}" ;; esac
[ "$LAST" = "1" ] && LAST_NAME="키노트" || LAST_NAME="예배 발표기"
echo "무엇으로 발표하시나요?"
echo "  1. 키노트       (키노트 화면 위에 자막을 겹칩니다)"
echo "  2. 예배 발표기  (PPT 파일을 우리 발표기로 엽니다)"
while true; do
  read -rp "번호를 누르고 Enter (그냥 Enter = $LAST. $LAST_NAME): " PICK || PICK=""
  PICK="$(printf '%s' "${PICK:-$LAST}" | tr -d '[:space:].')"
  case "$PICK" in 1|2) break ;; *) echo "1 또는 2를 눌러 주세요." ;; esac
done
echo "$PICK" > .last-show 2>/dev/null || true
echo

# 2) 이번 주 설교 원고: "이번주 예배" 폴더에서 이름에 script 가 들어간 .json 중 가장 마지막 것
SCRIPT_FILE="$(ls -1 "$FILES"/*script*.json 2>/dev/null | sort | tail -n 1 || true)"
if [ -n "$SCRIPT_FILE" ]; then
  echo "설교 원고: $(basename "$SCRIPT_FILE")"
  export SCRIPT="$SCRIPT_FILE"
else
  echo "설교 원고 파일 없음 → 원고 없이 실시간 번역만 합니다."
fi

if [ "$PICK" = "1" ]; then
  # 준비된 자막: 이름에 captions 또는 slides 가 들어간 .json 중 가장 최근 것
  CAPTIONS_FILE="$(ls -1t "$FILES"/*captions*.json "$FILES"/*slides*.json 2>/dev/null | head -n 1 || true)"
  if [ -n "$CAPTIONS_FILE" ]; then
    echo "준비된 자막: $(basename "$CAPTIONS_FILE")   ← 이번 주 파일이 맞는지 확인하세요"
    export CAPTIONS="$CAPTIONS_FILE"
  else
    echo "준비된 자막 파일 없음 → 모든 슬라이드에서 실시간 번역을 합니다."
  fi
  echo
  echo "키노트에서 이번 주 파일을 열고 평소처럼 재생하세요."
  MODE="keynote"
else
  echo
  echo "잠시 후 브라우저에 예배 발표기가 열립니다."
  echo "  '예배 PPT 열기' → 바탕화면 '이번주 예배' 폴더의 pptx와 자막 파일을 함께 고르세요."
  MODE="worship"
fi
echo
[ "$MIC" = "phone" ] && MODE="$MODE-phone"
exec bash start-mac.sh "$MODE"
