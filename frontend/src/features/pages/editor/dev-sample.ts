/** Starting content for the dev harness: one of every block in the "본문 편집" row of the design document. */
export const SAMPLE_MARKDOWN = [
  '# 편집기 개발 화면',
  '여기에 한글로 직접 써 보세요. **굵게**, *기울임*, ~~취소선~~, `인라인 코드`, ==하이라이트==, [링크](https://example.com).',
  '## 목록',
  '- 글머리 하나\n- 글머리 둘\n  - 중첩 항목',
  '1. 번호 하나\n2. 번호 둘',
  '- [ ] 할 일\n- [x] 끝낸 일',
  '> 인용문입니다.',
  '---',
  '```python\ndef hello():\n    return "안녕"\n```',
  '> [!NOTE]\n> 콜아웃입니다.',
  '<details open>\n<summary>토글 제목</summary>\n\n토글 안의 본문입니다.\n\n</details>',
  '| 항목 | 값 |\n| --- | --- |\n| 가 | 1 |\n| 나 | 2 |',
  '오늘 [비상금 목표](pos://goals/1) 를 점검했다. 관련 기록: [독서 노트](pos://pages/2)',
].join('\n\n');
