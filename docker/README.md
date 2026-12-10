# Dev container

Pi runs only inside this container, never on the host.

```bash
docker build -t pi-route-dev docker/
docker run --rm -it --env-file .env -v "$PWD:/work" pi-route-dev
```

- `--env-file .env` passes the two API keys in as environment variables. The image itself contains no keys.
- Pi version is pinned with the `PI_VERSION` build argument (default `1.8.0`).
