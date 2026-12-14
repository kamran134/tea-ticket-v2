FROM node:22-alpine AS builder

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Public ids baked into the bundle; empty leaves that analytics tool off.
ARG VITE_META_PIXEL_ID=
ARG VITE_CLARITY_PROJECT_ID=
ENV VITE_META_PIXEL_ID=$VITE_META_PIXEL_ID VITE_CLARITY_PROJECT_ID=$VITE_CLARITY_PROJECT_ID
RUN npm run build

FROM nginx:1.27-alpine

COPY --from=builder /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80
