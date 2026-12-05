FROM eclipse-temurin:17-jdk-jammy

ARG ANDROID_COMMAND_LINE_TOOLS=13114758
ARG ANDROID_COMPILE_SDK=35
ARG ANDROID_BUILD_TOOLS=35.0.0
ARG ANDROID_NDK_VERSION=28.2.13676358
ARG RUST_VERSION=1.94.1
ARG CARGO_NDK_VERSION=4.1.2

ENV ANDROID_HOME=/opt/android-sdk \
    RUSTUP_HOME=/opt/rustup
ENV ANDROID_NDK_HOME=${ANDROID_HOME}/ndk/${ANDROID_NDK_VERSION} \
    PATH=/opt/rust-bin:${ANDROID_HOME}/cmdline-tools/latest/bin:${ANDROID_HOME}/platform-tools:${PATH}

RUN test "$(dpkg --print-architecture)" = amd64 \
    && apt-get update \
    && apt-get install -y --no-install-recommends build-essential ca-certificates curl git unzip \
    && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL --retry 3 \
      "https://dl.google.com/android/repository/commandlinetools-linux-${ANDROID_COMMAND_LINE_TOOLS}_latest.zip" \
      -o /tmp/android-tools.zip \
    && unzip -q /tmp/android-tools.zip -d /tmp/android-tools \
    && mkdir -p "${ANDROID_HOME}/cmdline-tools" \
    && mv /tmp/android-tools/cmdline-tools "${ANDROID_HOME}/cmdline-tools/latest" \
    && rm -rf /tmp/android-tools /tmp/android-tools.zip \
    && (yes | sdkmanager --sdk_root="${ANDROID_HOME}" --licenses) \
    && sdkmanager --sdk_root="${ANDROID_HOME}" \
      "platforms;android-${ANDROID_COMPILE_SDK}" \
      "build-tools;${ANDROID_BUILD_TOOLS}" \
      "ndk;${ANDROID_NDK_VERSION}"

# Keep toolchain binaries separate from Cargo's per-user download cache.
RUN curl -fsSL --retry 3 https://sh.rustup.rs -o /tmp/rustup-init.sh \
    && CARGO_HOME=/opt/rust-bootstrap sh /tmp/rustup-init.sh -y --no-modify-path \
      --profile minimal --default-toolchain "${RUST_VERSION}" --target aarch64-linux-android \
    && mv /opt/rust-bootstrap/bin /opt/rust-bin \
    && CARGO_HOME=/opt/rust-bootstrap cargo install --locked --root /opt \
      --version "=${CARGO_NDK_VERSION}" cargo-ndk \
    && mv /opt/bin/cargo-ndk /opt/rust-bin/cargo-ndk \
    && rm -rf /tmp/rustup-init.sh /opt/rust-bootstrap

WORKDIR /workspace/apps/android
CMD ["bash"]
