# Выкладка 0.5.0

Сервер работает на Node.js 24.24.0 без npm-зависимостей. Он стоит за nginx и наружу сам не смотрит. Сайт — статические файлы из `dist/` с базовым путём `/`.
Для импорта установите `poppler-utils`, Python 3, Pillow и `bubblewrap`. В production разбор PDF и DOCX требует разрешённых пользовательских пространств имён Linux. При запрете изоляции в контейнере оставьте доступным клиентский импорт. Не предоставляйте контейнеру привилегированный режим.

## Что положить на VPS

Распакуйте `ai-repetitor-rf-0.5.0-t13-server.zip`. В корне архива лежат `server/`, `public/modules/` и `docs/`, включая эту инструкцию. Чтобы повторить упаковку из рабочего дерева, выполните в корне репозитория (выходной ZIP должен быть новым):

```bash
python3 - <<'PYTHON'
import os, subprocess, zipfile

files = subprocess.check_output(["git", "ls-files", "-z", "--", "server/", "docs/", "public/modules/"])
with zipfile.ZipFile("ai-repetitor-rf-0.5.0-t13-server.zip", "x", zipfile.ZIP_DEFLATED) as archive:
    for name in files.split(b"\0"):
        if name:
            archive.write(os.fsdecode(name))
PYTHON
unzip -t ai-repetitor-rf-0.5.0-t13-server.zip docs/DEPLOY.md server/index.mjs
```

1. Каталог `server/` в `/opt/ai-repetitor/server`.
2. Рядом `docs/KEYS.md`, чтобы было видно, какие переменные заполнять.
3. `server/.env` по образцу `server/.env.example`. Права `600`, владелец — пользователь службы.
4. Содержимое `dist/` в `/var/www/ai-repetitor`.

Пользователь и каталог данных:

```bash
sudo useradd --system --create-home --home-dir /var/lib/ai-repetitor ai-repetitor
sudo install -d -m 0700 -o ai-repetitor -g ai-repetitor /var/lib/ai-repetitor
```

В `.env` укажите `DATA_DIR=/var/lib/ai-repetitor`. Для теста оставьте `BILLING_ENABLED=false`.

## Обновление с предыдущих сборок

Остановите запись в старой службе. Определите её фактический `DATA_DIR`. Скопируйте весь каталог, включая SQLite, WAL, старые профили и файл соли, и сохраните отдельно закрытую конфигурацию. Перед обновлением восстановите копию в изолированном каталоге и проверьте целостность SQLite. Службе production обязательны прежний `SERVER_SALT` длиной от 32 символов и точный список `CORS_ORIGIN`. Если раньше использовался локальный файл соли, перенесите его значение в защищённое хранилище без вывода в терминал. Первое открытие привяжет базу к секрету.

«Тест 12» не добавляет миграций и переменных окружения. Обновите сервер и `dist/` вместе: клиент передаёт контекст темы, который проверяет новый сервер. Модули, скачанные до обновления, открываются в режиме «без прикреплённого учебника». Чтобы получить содержание тем из файла программы, скачайте программу заново.

Вместе обновите веб-клиент, сервер и парты. Версия 0.5.0 «тест 11» требует идентификаторы попыток и версий заданий. Миграции 007–013 применяются при запуске. При ошибке контрольной суммы восстановите оригинальные файлы миграций. При ошибке чтения старых профилей сохраните исходный файл и его копию `.recovery`, затем восстановите файл из проверенной резервной копии. Никогда не заменяйте его пустым списком. При откате возвращайте согласованный комплект старого сервера, интерфейса, базы и конфигурации.

Проверьте `/api/health`, повторный вход, подтверждение контакта, урок и повтор прерванной попытки. Поля готовности отражают конфигурацию. Они не выполняют пробных обращений и не подтверждают наличие кредита у поставщика.

### Веб-вход и скачивание Windows

Пути `/` и `/app/` открывают семейную парту. Веб и Windows должны обращаться к одному API. Для микрофона в браузере нужен HTTPS и разрешение пользователя. Укажите рабочий веб-origin и разрешённые origins приложения в существующем `CORS_ORIGIN`.

Публикуйте HTML и `client-version.json` вместе после загрузки хешированных файлов. Обновление откладывается на уроке, в продлёнке, при заполнении формы, активной озвучке и во время входа. Установщик не входит в веб-сборку автоматически. Ссылка появится при указании пути и контрольной суммы, описанных ниже.

В голосовом уроке нажмите сферу для начала работы. Проверьте отключение микрофона, паузу, переход к форме ПИН, отказ в доступе, прерывание фразы и ввод текстом. Для имитации используйте `node scripts/screenshots-worksheet.mjs` после веб-сборки на машине с Chrome и Playwright. Скрипт перехватывает все запросы страницы.

## systemd

Файл юнита лежит в репозитории: `server/ai-repetitor.service`.

```bash
sudo cp /opt/ai-repetitor/server/ai-repetitor.service /etc/systemd/system/ai-repetitor.service
sudo systemctl daemon-reload
sudo systemctl enable --now ai-repetitor
sudo systemctl status ai-repetitor
```

Проверка с самого сервера: `curl -s http://127.0.0.1:8787/api/health`. В ответе `modelReady` и `speechReady` показывают, заданы ли ключи. Самих ключей в ответе нет.

## nginx

Сайт и API на одном домене, чтобы телефон открывал микрофон по HTTPS.

`add_header` в nginx не наследуется во вложенный `location`, поэтому заголовки безопасности повторяются в каждом блоке. Стили прелоадера лежат в `/boot.css`, inline-стилей на страницах нет.

```nginx
server {
    listen 80;
    server_name repetitor.example.ru;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    http2 on;
    server_name repetitor.example.ru;
    root /var/www/ai-repetitor;
    index index.html;
    client_max_body_size 1m;

    gzip on;
    gzip_proxied any;
    gzip_types text/css application/javascript application/json image/svg+xml;

    location /api/ {
        gzip off;
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_buffering off;
        proxy_read_timeout 120s;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";
    }

    location = /api/homework/photo {
        client_max_body_size 7m;
        gzip off;
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location = /api/stt {
        client_max_body_size 4m;
        gzip off;
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_read_timeout 120s;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location = /api/account/import {
        client_max_body_size 2m;
        gzip off;
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location /assets/ {
        add_header Cache-Control "public, max-age=31536000, immutable" always;
        add_header X-Content-Type-Options "nosniff" always;
        try_files $uri =404;
    }

    location = /client-version.json {
        add_header Cache-Control "no-store" always;
        add_header X-Content-Type-Options "nosniff" always;
        try_files $uri =404;
    }

    location ~ ^/(modules/|favicon\.svg|og\.png|boot\.css|boot-noscript\.css) {
        add_header Cache-Control "public, max-age=3600" always;
        add_header X-Content-Type-Options "nosniff" always;
        try_files $uri =404;
    }

    location /owner/ {
        add_header Cache-Control "no-store" always;
        add_header X-Content-Type-Options "nosniff" always;
        add_header Referrer-Policy "no-referrer" always;
        add_header X-Frame-Options "DENY" always;
        add_header Strict-Transport-Security "max-age=15552000" always;
        add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;
        add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; frame-src 'none'; form-action 'self'" always;
        try_files $uri $uri/ /owner/index.html;
    }

    location /app/ {
        add_header Cache-Control "no-store" always;
        add_header X-Content-Type-Options "nosniff" always;
        add_header Referrer-Policy "strict-origin-when-cross-origin" always;
        add_header X-Frame-Options "DENY" always;
        add_header Strict-Transport-Security "max-age=15552000" always;
        add_header Permissions-Policy "camera=(self), microphone=(self), geolocation=()" always;
        add_header Content-Security-Policy "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; frame-src 'none'; form-action 'self'" always;
        try_files $uri $uri/ /app/index.html;
    }

    location / {
        add_header Cache-Control "no-store" always;
        add_header X-Content-Type-Options "nosniff" always;
        add_header Referrer-Policy "strict-origin-when-cross-origin" always;
        add_header X-Frame-Options "DENY" always;
        add_header Strict-Transport-Security "max-age=15552000" always;
        add_header Permissions-Policy "camera=(self), microphone=(self), geolocation=()" always;
        add_header Content-Security-Policy "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; frame-src 'none'; form-action 'self'" always;
        try_files $uri $uri/ /index.html;
    }
}
```

Сервер отправляет события SSE после получения и проверки полного ответа модели. Клиент ждёт подтверждённое событие `done` и завершение потока. Для микрофона в браузере нужен защищённый контекст.

Порт 8787 в файрволе наружу не открывать. При локальном nginx из примера задайте `HOST=127.0.0.1` и `TRUST_LOCAL_PROXY=true` в окружении службы. Тогда минутные лимиты учитывают IP клиента из перезаписанного nginx заголовка `X-Real-IP`. Если служба слушает Docker-мост, а не loopback, добавьте адрес шлюза в `TRUSTED_PROXY_IPS`, обычно `172.17.0.1`. Иначе заголовок прокси игнорируется. `gzip` для `/api/` выключен, чтобы поток урока не ждал сжатия.

Для этой схемы задайте `CORS_ORIGIN=https://repetitor.example.ru,http://tauri.localhost` в окружении сервера, подставив домен веб-парты. Пример CSP разрешает веб-парте подключаться к API своего сайта. Для отдельного HTTPS-сервера задайте `VITE_API_ORIGINS` при сборке веб-парты. Перечисляйте разрешённые HTTPS-адреса через запятую без путей и завершающей косой черты. Добавьте эти адреса в `connect-src`, а адрес парты в `CORS_ORIGIN` сервера. Десктопная парта использует собственную CSP и позволяет родителю выбрать HTTPS-сервер.

## Docker

Из каталога `server/`:

```bash
docker build -t ai-repetitor-rf .
docker run -d --name ai-repetitor -p 127.0.0.1:8787:8787 \
  --env-file .env -e DATA_DIR=/data -e HOST=0.0.0.0 \
  -v ai-repetitor-data:/data ai-repetitor-rf
```

Явный `-e DATA_DIR=/data` имеет приоритет над `--env-file`. База `ledger.sqlite`, старые профили `profiles.json` и файл соли находятся в именованном томе `ai-repetitor-data`. Процесс работает от пользователя `node`. Если том раньше принадлежал root, один раз поправьте владельца: `docker run --rm -v ai-repetitor-data:/data alpine chown -R 1000:1000 /data`. Иначе служба не откроет базу.

Перед заменой старого контейнера узнайте его фактический путь и точки монтирования:

```bash
docker exec ai-repetitor node -e 'console.log(require("node:path").resolve(process.env.DATA_DIR || "/app/data"))'
docker inspect --format '{{range .Mounts}}{{println .Name .Destination}}{{end}}' ai-repetitor
```

Если старый каталог был смонтирован на тот же том, после остановки записи сделайте резервную копию и используйте этот том повторно. Если данные лежали в слое контейнера, остановите его и скопируйте каталог целиком до удаления контейнера. Например, для старого пути `/app/data` и нового пустого тома:

```bash
docker stop ai-repetitor
backup=$(mktemp -d)
docker cp ai-repetitor:/app/data/. "$backup/"
docker volume create ai-repetitor-data
docker run --rm -v ai-repetitor-data:/data -v "$backup:/backup:ro" ai-repetitor-rf \
  sh -c 'test -z "$(ls -A /data)" && cp -a /backup/. /data/'
```

Сохраните конфигурацию с прежним `SERVER_SALT`, если он был задан. Переносите все файлы, включая возможные служебные файлы SQLite. После успешного копирования сохраните старый остановленный контейнер под другим именем, запустите новый командой выше и проверьте вход в прежний аккаунт, профиль и активированный промокод. Для проверки пересоздайте новый контейнер с тем же именованным томом и повторите эти действия.

## Локально без ключей

В корне репозитория:

```bash
npm ci
npm run server
npm run dev
```

Откройте `http://127.0.0.1:43123/`. Vite направляет `/api` на порт 8787. Зарегистрируйте родителя, подтвердите контакт по инструкции ниже, добавьте ученика и выберите «Войти как ученик». Windows дополнительно сохраняет локальный ПИН. При отсутствии ключа модели парта предложит демо.

## Программа Windows

Проект использует Tauri 2. Требуется Rust от 1.89. CI использует 1.95.0 и Node.js 24.24.0. Сначала выполняются интеграционные тесты на Linux, затем проверки клиента, Rust и сборка NSIS на Windows. WebView2 входит в автономный установщик. Проверьте установку без сети в чистой системе, отказ в доступе к микрофону, переключение мониторов, повторный запуск и удаление приложения.

Адрес API выбирает родитель под ПИН из списка `connect-src` в `src-tauri/tauri.conf.json`. Для новой среды сначала измените доверенные адреса сборки, согласуйте CORS и пересоберите приложение. Отсутствие или повреждение настроек требует повторного выбора. Локальный идентификатор случайный и разделён по серверу. Прежняя привязка устройства может потребовать переноса с участием оператора. Повреждение файла ПИН требует восстановления из резервной копии. Киоск ограничивает окно приложения, не блокирует другие мониторы, системные сочетания клавиш и завершение процесса. В классах используйте ограниченную учётную запись Windows.

Обычный артефакт CI предназначен для испытаний. На выделенной машине Windows для выпуска с подписью используйте PowerShell и команду `./scripts/build-windows-signed.ps1 -PublisherThumbprint $publisher`. Передайте в переменной `$publisher` согласованный публичный отпечаток сертификата издателя из системного хранилища. Закрытый ключ остаётся на машине подписания. Tauri подписывает исполняемый файл и установщик. Скрипт проверяет Authenticode, отпечаток обоих файлов и вычисляет SHA-256. Сохраните прежний подписанный пакет для отката.

Для публикации задайте `VITE_WINDOWS_INSTALLER_URL=/downloads/ai-repetitor-rf-0.5.0-x64-setup.exe` и `VITE_WINDOWS_INSTALLER_SHA256` при сборке сайта. Добавьте файл после завершения Vite. В корне проекта выполните `./scripts/verify-windows.ps1 -RequireSignature -PublisherThumbprint $publisher -WebRoot ./dist`. Скрипт сверит локальную копию в downloads, имя и контрольную сумму в клиенте. В изолированной копии сайта проверьте ответ HTTP 200 и хеш файла по этому пути. Пользователь скачивает пакет по HTTPS, сверяет хеш через `Get-FileHash` и подпись через `Get-AuthenticodeSignature`, затем закрывает парту и устанавливает совместимый клиент. Автоматического обновления нет.

## Загрузка программ

Кэш извлечённого текста действует 30 минут в пределах процесса и хранит до 80 файлов в пределах 32 МиБ. При обновлении перенесите в действующее окружение новые значения `PROGRAM_RATE_PER_MIN=30`, `PROGRAM_IP_RATE_PER_MIN=30`, `PROGRAM_TOTAL_RATE_PER_MIN=180` и `PROGRAM_MAX_IN_FLIGHT=4`. Старые явные значения сохраняют приоритет.

## Родитель, ученики и контакты

В тесте 15 регистрация по email и занятия требуют подтверждения адреса. Для разработки без почты предусмотрен DEV_LOG_MAIL_CODES=true только вне production. SMTP-реле настраивается в sendmail. Для писем задайте абсолютный путь `RESET_SENDMAIL_PATH` и адрес `RESET_MAIL_FROM`. Код одноразовый, имеет пять попыток и срок 15 минут. Новый код сброса пароля начинает действовать после приёма транспортом. При отказе прежний код остаётся в силе. Смена контакта требует недавнего входа и подтверждения нового адреса. После подтверждения остальные сеансы отзываются.

Для телефона и недоступной почты используйте отдельную роль восстановления на уровне ОС. Оператор сверяет личность по ранее проверенному каналу, фиксирует обращение и передаёт одноразовый код только подтверждённому получателю. Операции `contact-code` и `reset-code` программы `server/admin.mjs` принимают логин и требуют `RECOVERY_OPERATOR`, идентификатор завершённой проверки `RECOVERY_CHECK` и новый файл `ADMIN_OUTPUT_FILE` в закрытом каталоге. Файл создаётся исключительно для владельца с режимом 0600. Удалите его после передачи. Не сохраняйте коды в заявках и журналах. Автоматического SMS-шлюза нет.

При F5 клиент использует токен обновления из sessionStorage текущей вкладки. Сервер проверяет срок и заменяет токен. При обычном открытии страницы вход родителя не восстанавливается. Родительский доступ блокируется через 10 минут неактивности либо через 30 минут после входа. Для удаления, переноса, смены подтверждённого адреса и оплаты нужен вход за последние пять минут. На доверенном устройстве можно сохранить вход ученика в защищённой cookie `__Host-airf-refresh` с атрибутами HttpOnly и Secure. В межсайтовом WebView2 требуется поддержка Partitioned. Поддерживается один запомненный ученик на origin сервера и раздел браузера. Парта Windows не читает прежние записи диспетчера учётных данных. При снятии старой версии администратор пользователя может удалить устаревшую запись вручную.

Старые профили импортируются из `profiles.json` в SQLite один раз. Для синхронизации отдельно вводятся локальный ПИН и старый серверный ПИН. При необходимости задайте временную привязку через `PROFILE_ENROLLMENT_CODES`. Сервер выдаёт доступ на десять минут. Перенос в семью требует выбора учеников после просмотра. Несинхронизированные изменения видны в интерфейсе. В библиотеке родитель с ранее установленным ПИН может распределить материалы из общего хранилища по одному файлу. Срок локальной записи составляет 90 дней, очистка происходит при чтении этой библиотеки. Удалите ненужные материалы вручную на каждом устройстве.

## Квоты и оплата

Семья получает TRIAL_MINUTES=5 учебных минут на TRIAL_PERIOD_HOURS=24 часа с первого использования. Подтверждённым владельцам из UNLIMITED_EMAILS и семьям с промодоступом квота не нужна. Промокод скидки влияет только на цену. Сервер резервирует интервалы до 15 секунд при операциях и сигналах активности. После остановки остаток интервала может составить до 15 секунд. Старые маршруты учёта устройства не дают доступа к урокам.

Тарифы в server/plans.json пока черновые. Настройки PLAN_*_LESSONS и PLAN_*_RUBLES меняют число уроков за месяц и цену. LESSON_DURATION_MINUTES задаёт продолжительность урока. После перерыва в 10 минут начинается новый платный урок. LESSON_DAILY_LIMIT ограничивает число стартов за сутки UTC. Ноль отключает дневной лимит.

Оставьте BILLING_ENABLED=false. Квота действует независимо от этого флага. В t15 нет внешнего транспорта ЮKassa при запуске сервера. Для тестирования на отдельной базе вне production можно задать BILLING_SIMULATION=true. Такой заказ выдаёт настоящую запись подписки в этой базе без списания денег. Не переносите тестовые данные в рабочую базу. Следующее описание относится к контракту интеграции, который тестируется с подменённым транспортом.

Тариф, срок и версия цены берутся из `server/plans.json`. Заказ сохраняет сумму в копейках, скидку и номер операции. Покупка разовая, продление с новой оплатой. При повторе отправляйте прежний номер операции. Если ответ на создание потерян, выберите «Продолжить оформление заказа» в кабинете. Сервер повторит запрос с исходным ключом идемпотентности в пределах суток. Позднее потребуется сверка оператором. Уведомления `payment.succeeded`, `payment.waiting_for_capture`, `payment.canceled`, `refund.succeeded` направляются на `POST /api/payments/webhook`. Сервер запрашивает актуальный объект у ЮKassa. Возвращение браузера и содержимое уведомления сами по себе не подтверждают покупку. Семья может запросить статус снова. Оператор оплаты может выполнить `POST /api/admin/payments/reconcile`, `cancel` для ожидающего подтверждения платежа или `refund` для полного возврата. Передаются идентификатор заказа `order`, уникальный UUID операции `operation` и отдельное подтверждение `confirm`. Проверяйте фактическое поле `state` в ответе. Частичные возвраты и автопродление не предусмотрены.

## Операторы и ограничения

`ADMIN_OPERATORS` содержит закрытый JSON-массив записей с уникальными `id`, `role`, `token`. Роль `reader` читает списки, `promo` создаёт и отключает коды, `payment` работает с заказами. Для изменяющих ролей необходим отдельный `confirm`. Используйте разные случайные секреты длиной от 32 символов. Сеанс `/api/admin/session` привязан к IP и действует пять минут. В интерфейсе `/owner/` результат выдачи кода и состояние списка показаны отдельно. При утрате кода проверьте выдачу в журнале, отключите старый код и создайте новый с другим UUID. Отключение блокирует новые активации. Уже выданный доступ сохраняется.

При запуске консольного `server/admin.mjs` используйте то же окружение, путь данных и пользователя ОС, что у службы. Команды `stats`, `users`, `paid`, `events` предназначены для защищённого терминала. Для выдачи промокода через CLI также требуется новый `ADMIN_OUTPUT_FILE`.

У каждой группы маршрутов есть пределы по субъекту, IP и серверу. Расход поставщиков ограничивается отдельно от минутных запросов. Задайте положительные целочисленные цены `*_UNIT_PRICE` в единой единице за токен, секунду или символ и суточные пределы `PROVIDER_FAMILY_DAILY_UNITS`, `PROVIDER_PROFILE_DAILY_UNITS`, `PROVIDER_TOTAL_DAILY_UNITS`. До получения usage резервируется верхняя оценка. При неизвестном результате резерв сохраняется до конца суток. Повторный синтез получает отдельный резерв. Удачный ответ из кэша учитывается в `provider_daily` в группе `TTS:cache` с нулевым расходом поставщика. Контролируйте таблицу `provider_jobs` и сверяйте её с фактическим счётом. Выключатель `PROVIDERS_ENABLED=false` блокирует модель и речь. Настройка прямого API, фото и доверенных CA описана в [KEYS.md](KEYS.md).

## Хранение и диагностика

Отчёт ученика показывает по 100 модулей и тем на странице, последние 90 учебных дней и 30 проверок. Зачёт требует серверной проверки. История попыток и текст проверок очищаются через 90 дней, интервалы активности через 400 дней, сохранённые результаты отдельных ходов через 30 дней. Очистка проходит при запуске и затем каждый час порциями до 500 записей из таблицы. Место и последние реплики для продолжения темы сохраняются отдельно. Данные профиля удаляются при удалении ученика.

В системном журнале используйте события `operation` для времени и класса результата по операциям речи и модели. Почасовая запись `maintenance` содержит длительность очистки, задержку цикла событий p99 и размер WAL в байтах. Сопоставьте значения до и после обновления под своей нагрузкой. При восстановлении резервной копии в закрытом контуре отключите провайдеров, отправку почты и оплату. Сверьте контрольные суммы миграций, список учеников и последнюю позицию на синтетической семье.

## Локальная речь

Установка faster-whisper и Piper, выбор голоса и откат описаны в [инструкции для администратора](DEPLOY-local-speech.md).
