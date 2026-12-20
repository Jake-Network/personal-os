# Google 시세 연결

계좌·잔액·보유 수량·평균단가·부채·거래의 원본은 이 컴퓨터의 DB다. Google 연결이 없어도 입력과 조회가 된다. Google은 새로 만든 시세 전용 파일(`Quotes`, `FX`)에만 쓴다. 이 파일에는 정규화한 거래소·티커·통화쌍과 서버가 만든 수식만 보내고, 계좌명·수량·원가·평가액·로컬 ID·메모는 보내지 않는다. Google에는 조회한 티커 목록이 남는다. 거래소 없이 입력한 미국 티커는 [Nasdaq 공식 종목 목록](https://www.nasdaqtrader.com/trader.aspx?id=symboldirdefs) 전체를 내려받아 확인하므로, 이 과정에서 티커가 외부로 나가지 않는다.

## 설정

Google Cloud에서 Sheets API를 켜고 웹 애플리케이션 OAuth 클라이언트를 발급한다. 요청 scope는 `openid`, `email`, `https://www.googleapis.com/auth/drive.file`이다. `drive.file`은 앱이 만든 파일에 대한 권한이며 탭 단위로 제한되지 않는다.

```dotenv
GOOGLE_OAUTH_CLIENT_ID=your-client-id
GOOGLE_OAUTH_CLIENT_SECRET=your-client-secret
# 운영용 compose에서는 웹 서버를 통해 callback을 전달한다.
GOOGLE_OAUTH_REDIRECT_URI=http://127.0.0.1:5173/api/finance/google/callback
```

네이티브 개발에서 백엔드가 callback을 직접 받으려면 포트를 8000으로 두고 같은 URI를 Google Console에 등록한다. `localhost`와 `127.0.0.1`은 다른 쿠키 호스트이므로 브라우저 주소를 하나로 통일한다. OAuth를 시작할 때 앱 잠금이 풀려 있어야 한다. 그 뒤 `/settings/market`에서 **시세 파일 만들기**를 누른다.

- 예전의 `spreadsheets`·`spreadsheets.readonly` 승인은 코드의 scope를 바꿔도 철회되지 않는다. [Google 계정 연결 관리](https://myaccount.google.com/connections)에서 해제하고 다시 연결한다. 예전 Google 파일에 있던 개인정보도 자동으로 지워지지 않는다.
- Google 계정을 바꿨다면 **현재 계정으로 새 시세 파일 연결**을 쓴다. 생성에 실패하면 기존 연결을 유지한다.
- 운영 Docker에서 `Unable to find the server at sheets.googleapis.com`이 뜨면, egress 프록시 지원에 필요한 `PySocks`가 없는 이전 이미지일 가능성이 높다. 이미지를 다시 빌드한다. 프록시 우회나 허용 호스트 확장은 필요 없다.

## 시세 갱신의 한계

- 수동·자동 갱신은 5분 공통 제한을 받는다. 새 종목은 이 제한과 Google의 수식 계산 대기 때문에 반영이 늦을 수 있다.
- 티커는 거래소를 포함한 Google 코드로 쓴다. 예: `NASDAQ:NVDA`, `NYSEARCA:SCHD`, `NYSEAMERICAN:종목코드`.
- Google 시세는 최대 20분 늦을 수 있고 모든 시장을 지원하지 않는다. 지원하지 않는 종목은 출처와 날짜를 붙여 가격을 직접 입력한다.
- 과거 `GOOGLEFINANCE` 배열은 Sheets API로 조회할 수 없으므로 월말 종가 근거로 쓰지 않는다.

## 예전 Sheets 자료

`/settings/market`의 **예전 Sheets 자료 옮기기**에서 저장된 import의 행·누락·충돌을 미리 보고 편입한다. 원본 행 매핑을 보존하므로 같은 import를 다시 실행해도 중복으로 만들지 않는다. 과거 스냅샷과 정정 기록은 재계산하지 않는다.
