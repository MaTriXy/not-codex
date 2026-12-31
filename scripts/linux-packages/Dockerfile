# Builds and checks the Linux packages. See docs/operations/03_release.md.
# Ubuntu 24.04 is the oldest system the packages support, so its glibc sets the build limit
# (scripts/linux-glibc.ts). To move the base image, change the digest here.
FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09 AS build

# build.sh reads both versions from package.json.
ARG NODE_VERSION
ARG PNPM_VERSION
ARG RUST_VERSION=1.101.0

ENV DEBIAN_FRONTEND=noninteractive RUSTUP_HOME=/opt/rustup RUSTUP_TOOLCHAIN=${RUST_VERSION}
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    binutils build-essential ca-certificates curl file git imagemagick libsecret-1-dev \
    patchelf pkg-config python3 rustup unzip xz-utils \
    libasound2t64 libatspi2.0-0t64 libgbm1 libgtk-3-0t64 libnss3 libxss1 libxtst6 \
  && rustup toolchain install "$RUST_VERSION" --profile minimal --no-self-update \
  && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
  name="node-v${NODE_VERSION}-linux-x64"; cd /tmp; \
  curl -fsSLO "https://nodejs.org/dist/v${NODE_VERSION}/${name}.tar.xz"; \
  curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt" | grep " ${name}.tar.xz\$" | sha256sum -c -; \
  tar -xJf "${name}.tar.xz" -C /usr/local --strip-components=1 --no-same-owner; \
  rm "${name}.tar.xz"; \
  npm install --global --allow-scripts=pnpm "pnpm@${PNPM_VERSION}"; \
  pnpm --version
# The build runs as the user who started it, so its files belong to that user.
RUN install -d -m 1777 /work /home/build
ENV HOME=/home/build
WORKDIR /work

# A plain desktop: no compiler, no Node modules, no libraries that the packages do not ask for.
# Installing the .deb here proves that its list of dependencies is complete.
FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09 AS check
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates dbus fonts-dejavu-core xauth xvfb
# Node starts the check. Its extra library stays out of the system, where it could hide a missing
# dependency of the packages.
COPY --from=build /usr/local/bin/node /usr/lib/x86_64-linux-gnu/libatomic.so.1 /opt/check/
