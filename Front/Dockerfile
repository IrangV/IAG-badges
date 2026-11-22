# Image du front EventFlow : build Angular, puis fichiers statiques servis par nginx non
# privilégié (UID 101, port 8080). La racine reste en lecture seule : nginx n'écrit que dans
# /tmp (emptyDir monté par le chart), voir nginx.conf.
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
# L'entrypoint de l'image modifie /etc/nginx au démarrage : on lance nginx directement.
ENTRYPOINT ["nginx", "-g", "daemon off;"]
