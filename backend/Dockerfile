FROM python:3.12-slim

WORKDIR /app

# Forwarded addresses only count when a deployment explicitly trusts its ingress.
ENV FORWARDED_ALLOW_IPS=""

COPY requirements.txt .

RUN pip install --no-cache-dir --only-binary=:all: --no-deps -r requirements.txt \
    && pip check

RUN groupadd --gid 10001 studydesk \
    && useradd --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin studydesk \
    && chown studydesk:studydesk /app \
    && install -d -m 0750 -o studydesk -g studydesk /data/uploads

# Compose Watch syncs source into /app as the runtime user.
COPY --chown=studydesk:studydesk __init__.py database.py main.py seed.py ./
COPY --chown=studydesk:studydesk core/ ./core/
COPY --chown=studydesk:studydesk models/ ./models/
COPY --chown=studydesk:studydesk routers/ ./routers/

USER 10001:10001
EXPOSE 8000

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
