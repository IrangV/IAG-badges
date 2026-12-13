# EventFlow front-end image: Angular build, then static files served by unprivileged nginx
# (UID 101, port 8080). The root stays read-only: nginx only writes to /tmp (emptyDir mounted
# by the chart), see nginx.conf.
FROM node:24.22.3-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginxinc/nginx-unprivileged:1.31.7-alpine
COPY nginx.conf /etc/nginx/nginx.conf
COPY --from=build /src/dist/Front/browser /usr/share/nginx/html
USER 101:101
EXPOSE 8080
# The image entrypoint modifies /etc/nginx at startup: run nginx directly.
ENTRYPOINT ["nginx", "-g", "daemon off;"]
