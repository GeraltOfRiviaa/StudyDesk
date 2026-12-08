FROM node:22-alpine3.21 AS base
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts
COPY . .

FROM base AS dev
EXPOSE 5173
CMD ["npm", "run", "dev", "--", "--host"]

FROM base AS build
ARG VITE_API_URL
RUN npm run build

FROM nginx:1.28.0-alpine AS prod
RUN sed -i -e '/^user[[:space:]]/d' -e 's|^pid[[:space:]].*|pid /tmp/nginx.pid;|' /etc/nginx/nginx.conf \
    && chown nginx:nginx /var/cache/nginx
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
USER nginx
EXPOSE 8080
CMD ["nginx","-g","daemon off;"]
