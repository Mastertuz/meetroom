proxy_pass http://meetroom_app;
proxy_http_version 1.1;
proxy_set_header Connection "";
proxy_set_header Host $http_host;   # вместе с портом: по нему приложение сверяет Origin при обновлении сессии
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Request-Id $request_id;
