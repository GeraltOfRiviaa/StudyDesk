FROM python:3.12-slim AS base

WORKDIR /app

# Forwarded addresses only count when a deployment explicitly trusts its ingress.
ENV FORWARDED_ALLOW_IPS=""

COPY requirements.txt .

RUN pip install --no-cache-dir --only-binary=:all: --no-deps -r requirements.txt \
    && pip check

RUN groupadd --gid 10001 studydesk \
    && useradd --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin studydesk \
    && install -d -m 0750 -o studydesk -g studydesk /data/uploads

COPY __init__.py database.py main.py ./
COPY core/ ./core/
COPY models/ ./models/
COPY routers/ ./routers/
RUN chmod -R go-w /app

EXPOSE 8000

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]

FROM base AS dev
COPY seed.py ./
# Compose Watch syncs source into /app as the runtime user.
RUN chown -R studydesk:studydesk /app
USER 10001:10001

FROM base AS prod
USER 10001:10001
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--root-path", "/api"]
