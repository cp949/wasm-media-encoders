all: wasm-prod

.PHONY: all wasm-dev wasm-prod clean FORCE

MAKEFLAGS += --no-builtin-rules
.DELETE_ON_ERROR:
.NOTPARALLEL:

wasm_path := src/wasm
.PRECIOUS: $(wasm_path)/%/.native-key
wasm_publish_path := wasm
prod_subpath := build
dev_subpath := build-dev

wasm_prod_path := $(wasm_path)/$(prod_subpath)
wasm_dev_path := $(wasm_path)/$(dev_subpath)

lame_wasm_path := $(wasm_path)/lame
# libogg는 Vorbis와 Opus가 함께 쓴다. 소스 위치는 Vorbis 디렉터리에 있다.
ogg_wasm_path := $(wasm_path)/vorbis
opus_wasm_path := $(wasm_path)/opus
flac_wasm_path := $(wasm_path)/flac

lame_src_path := $(lame_wasm_path)/lame-src
ogg_src_path := $(ogg_wasm_path)/ogg-src
vorbis_src_path := $(ogg_wasm_path)/vorbis-src
opus_src_path := $(opus_wasm_path)/opus-src
# Opus가 지원하지 않는 샘플레이트를 48 kHz로 바꾸는 리샘플러(resample.c 한 파일만 컴파일한다).
speexdsp_src_path := $(opus_wasm_path)/speexdsp-src
flac_src_path := $(flac_wasm_path)/flac-src

# libopus와 libFLAC의 CMake는 `git describe`로 vendor 문자열(OpusTags, FLAC VORBIS_COMMENT)의 버전을 정한다.
# 태그 없이 얕게 받은 서브모듈이나 git 없는 소스에서는 문자열이 달라져 WASM 바이트가 바뀌므로 git을 쓰지 못하게 막는다.
# - libopus: git을 끄고 vendor-versions.json의 opus.packageVersion을 직접 넘긴다(이 값이 원본이다).
# - libFLAC: git을 끄면 소스의 `project(FLAC VERSION ...)`과 format.c의 날짜로 정해진다.
#   vendor-versions.json의 flac.vendorString은 그 결과의 기대값이다.
# 서브모듈을 올리면 vendor-versions.json의 두 코덱 항목(버전·문자열과 commit)을 함께 바꾼다.
# `src/__tests__/vendor-versions.test.ts`가 서브모듈 커밋과 commit을, opus.test.ts와 flac.test.ts가
# 출력의 vendor 문자열을 대조한다.
opus_package_version := $(shell node -p "require('./vendor-versions.json').opus.packageVersion")

WASM_METADCE ?= $(shell command -v wasm-metadce || printf "%s/../bin/wasm-metadce" "$$(dirname "$$(command -v emcc)")")

# SDK·코덱 소스가 바뀌면 이전 CMake/autoconf 빌드 디렉터리를 재사용하지 않는다.
ifneq ($(MAKECMDGOALS),clean)
native_key := $(shell { pwd; command -v emcc; emcc --version; "$(WASM_METADCE)" --version; \
	sha256sum Makefile vendor-versions.json; find $(lame_src_path) $(ogg_src_path) $(vorbis_src_path) $(opus_src_path) $(flac_src_path) \
	\( -name .git -o -name build -o -name build-dev \) -prune -o -type f -print0 \
	| sort -z | xargs -0 sha256sum; } | sha256sum | cut -c1-16)
endif
native_path := $(wasm_path)/build-codecs/$(native_key)
lame_build_path := $(native_path)/lame
ogg_build_path := $(native_path)/ogg
vorbis_build_path := $(native_path)/vorbis
opus_build_path := $(native_path)/opus
flac_build_path := $(native_path)/flac

wasm_libogg_dep := $(ogg_build_path)/%/lib/libogg.a
wasm_ogg_deps := \
	$(wasm_libogg_dep) \
	$(vorbis_build_path)/%/lib/libvorbis.a \
	$(vorbis_build_path)/%/lib/libvorbisenc.a
wasm_opus_deps := \
	$(wasm_libogg_dep) \
	$(opus_build_path)/%/lib/libopus.a
wasm_lame_deps := $(lame_build_path)/%/lib/libmp3lame.a
wasm_common_deps := $(wasm_path)/abi.h $(wasm_path)/enc_buffers.h $(wasm_path)/ogg_out.h $(wildcard $(wasm_path)/generated/*.h) package.json Makefile

define make_prod_and_dev
	$(foreach dep,$(1),$(subst %,$(prod_subpath),$(dep)) $(subst %,$(dev_subpath),$(dep)))
endef

wasm_flac_deps := $(flac_build_path)/%/lib/libFLAC.a

wasm_all_deps := $(call make_prod_and_dev,$(wasm_lame_deps) $(wasm_ogg_deps) $(wasm_opus_deps) $(wasm_flac_deps))
wasm_all_deps_dirs := $(call make_prod_and_dev,$(lame_build_path)/%/ $(ogg_build_path)/%/ $(vorbis_build_path)/%/ $(opus_build_path)/%/ $(flac_build_path)/%/)

# wasm_output은 codecs.json에서 생성한다(pnpm gen:codecs).
include codecs.mk
wasm_full_output := $(wasm_output:.wasm=_full.wasm)

package_version_define := -DNODE_PACKAGE_VERSION=\"$(shell node -p "require('./package.json').name + '-' + require('./package.json').version")\"

unexport NODE_OPTIONS

.SECONDARY: \
	$(wasm_all_deps) \
	$(wasm_all_deps_dirs) \
	$(wasm_prod_path)/ \
	$(wasm_dev_path)/ \
	$(wasm_publish_path)

.INTERMEDIATE: \
	$(call make_prod_and_dev,$(addprefix $(wasm_path)/%/,$(wasm_full_output))) \
	$(addprefix $(wasm_dev_path)/,$(wasm_full_output:=.map))

wasm-dev : emcc_flags := -O0 -g
wasm-dev : emcc_linker_flags := -O0 -g4 --source-map-base file:/$(abspath $(wasm_dev_path))
wasm-prod : emcc_flags := -Oz -flto
# Node 10의 WASM V8이 기본 설정에서 읽을 수 있는 명령만 내보낸다.
wasm-prod : emcc_linker_flags := -Oz -flto -Wl,--strip-all -s MIN_CHROME_VERSION=75 -mno-bulk-memory -mno-reference-types -mno-multivalue -mno-nontrapping-fptoint -mno-sign-ext

wasm-dev: $(addprefix $(wasm_dev_path)/,$(wasm_output) $(wasm_output:=.map))
wasm-prod: $(addprefix $(wasm_prod_path)/,$(wasm_output)) $(addprefix $(wasm_publish_path)/,$(wasm_output))
$(wasm_publish_path)/%.wasm : $(wasm_prod_path)/%.wasm | $(wasm_publish_path)
	cp $< $@

$(wasm_publish_path):
	mkdir -p $@

$(wasm_path)/%/:
	mkdir -p $@

$(lame_build_path)/%/lib/libmp3lame.a: \
	$(lame_src_path)/configure \
	| $(lame_build_path)/%/

	cd $(lame_build_path)/$* && \
	emconfigure "$(abspath $(lame_src_path))/configure" \
		CFLAGS="-DNDEBUG -DNO_STDIO $(emcc_flags)" \
		LDFLAGS="$(emcc_flags)" \
		--prefix="$(abspath $(lame_build_path)/$*)" \
		--disable-dependency-tracking \
		--disable-shared \
		--disable-gtktest \
		--disable-analyzer-hooks \
		--disable-decoder \
		--disable-frontend && \
	emmake make -j8 && \
	emmake make install

define build_full_wasm
	emcc $(filter %.c %.a,$^) \
	  -DNDEBUG \
		$(package_version_define) \
		$(extra_cflags) \
		$(emcc_linker_flags) \
		$(addprefix -I,$(includes)) \
		--no-entry \
		-s MALLOC=emmalloc \
		-s STACK_SIZE=5242880 \
		-s EXPORTED_FUNCTIONS=_malloc,_free \
		-s ALLOW_MEMORY_GROWTH \
		-s STANDALONE_WASM \
		-s NO_SUPPORT_ERRNO \
		-o $(@:.map=)
endef

$(wasm_path)/%/vorbis_full.wasm $(wasm_path)/%/vorbis_full.wasm.map : includes = $(ogg_build_path)/$*/include $(vorbis_build_path)/$*/include

$(wasm_path)/%/flac_full.wasm $(wasm_path)/%/flac_full.wasm.map : includes = $(flac_build_path)/$*/include

$(wasm_path)/%/opus_full.wasm $(wasm_path)/%/opus_full.wasm.map : includes = $(opus_build_path)/$*/include $(ogg_build_path)/$*/include $(speexdsp_src_path)/include $(speexdsp_src_path)/include/speex $(speexdsp_src_path)/libspeexdsp $(opus_wasm_path)/speex-config
$(wasm_path)/%/opus_full.wasm $(wasm_path)/%/opus_full.wasm.map : extra_cflags := -DOUTSIDE_SPEEX -DFLOATING_POINT -DRANDOM_PREFIX=opus_enc

$(wasm_path)/%/mp3_full.wasm $(wasm_path)/%/mp3_full.wasm.map : includes = $(lame_build_path)/$*/include

$(wasm_path)/%/vorbis_full.wasm $(wasm_path)/%/vorbis_full.wasm.map : \
	$(wasm_ogg_deps) \
	$(wasm_common_deps) \
	$(wasm_path)/%/.native-key \
	$(wasm_path)/vorbis/vorbis_enc.c \
	| $(wasm_path)/%/
	$(build_full_wasm)

$(wasm_path)/%/flac_full.wasm $(wasm_path)/%/flac_full.wasm.map : \
	$(wasm_flac_deps) \
	$(wasm_common_deps) \
	$(wasm_path)/%/.native-key \
	$(wasm_path)/flac/flac_enc.c \
	| $(wasm_path)/%/
	$(build_full_wasm)

$(wasm_path)/%/opus_full.wasm $(wasm_path)/%/opus_full.wasm.map : \
	$(wasm_opus_deps) \
	$(wasm_common_deps) \
	$(wasm_path)/%/.native-key \
	$(wasm_path)/opus/opus_enc.c \
	$(speexdsp_src_path)/libspeexdsp/resample.c \
	$(wasm_path)/opus/speex-config/speexdsp_config_types.h \
	| $(wasm_path)/%/
	$(build_full_wasm)

$(wasm_path)/%/mp3_full.wasm $(wasm_path)/%/mp3_full.wasm.map : \
	$(wasm_lame_deps) \
	$(wasm_common_deps) \
	$(wasm_path)/%/.native-key \
	$(wasm_path)/lame/lame_enc.c \
	| $(wasm_path)/%/
	$(build_full_wasm)

$(wasm_dev_path)/%.wasm.map : $(wasm_dev_path)/%_full.wasm.map
	cp $< $@

$(ogg_build_path)/%/lib/libogg.a: \
	$(ogg_src_path)/CMakeLists.txt \
	| $(ogg_build_path)/%/
	cd $(ogg_build_path)/$* && \
	emcmake cmake "$(abspath $(ogg_src_path))" \
		-DCMAKE_INSTALL_PREFIX=$(abspath $(ogg_build_path)/$*) \
		-DCMAKE_C_FLAGS="$(emcc_flags)" \
		-DCMAKE_MODULE_LINKER_FLAGS_INIT="$(emcc_flags)" \
		&& \
	cmake --build . --target install

$(vorbis_build_path)/%/lib/libvorbis.a $(vorbis_build_path)/%/lib/libvorbisenc.a: \
	$(vorbis_src_path)/CMakeLists.txt \
	$(ogg_build_path)/%/lib/libogg.a \
	| $(vorbis_build_path)/%/

	cd $(vorbis_build_path)/$* && \
	emcmake cmake "$(abspath $(vorbis_src_path))" \
		-DCMAKE_INSTALL_PREFIX=$(abspath $(vorbis_build_path)/$*) \
		-DCMAKE_C_FLAGS="$(emcc_flags)" \
		-DCMAKE_MODULE_LINKER_FLAGS_INIT="$(emcc_flags)" \
		-DOGG_INCLUDE_DIR=$(abspath $(ogg_build_path))/$*/include \
		-DOGG_LIBRARY=$(abspath $(ogg_build_path))/$*/lib/libogg.a \
		&& \
	emmake make all install

$(opus_build_path)/%/lib/libopus.a: \
	$(opus_src_path)/CMakeLists.txt \
	| $(opus_build_path)/%/

	@printf '%s\n' '$(opus_package_version)' | grep -Eq '^[0-9]+\.[0-9]+(\.[0-9]+)?$$' || \
		{ echo "vendor-versions.json의 opus.packageVersion이 올바르지 않습니다: '$(opus_package_version)'" >&2; exit 1; }
	cd $(opus_build_path)/$* && \
	emcmake cmake "$(abspath $(opus_src_path))" \
		-DCMAKE_INSTALL_PREFIX=$(abspath $(opus_build_path)/$*) \
		-DCMAKE_C_FLAGS="$(emcc_flags)" \
		-DCMAKE_MODULE_LINKER_FLAGS_INIT="$(emcc_flags)" \
		-DCMAKE_DISABLE_FIND_PACKAGE_Git=ON \
		"-DOPUS_PACKAGE_VERSION=$(opus_package_version)" \
		-DBUILD_SHARED_LIBS=OFF \
		-DOPUS_BUILD_PROGRAMS=OFF \
		-DOPUS_BUILD_TESTING=OFF \
		-DOPUS_DISABLE_INTRINSICS=ON \
		-DOPUS_HARDENING=OFF \
		-DOPUS_INSTALL_PKG_CONFIG_MODULE=OFF \
		-DOPUS_INSTALL_CMAKE_CONFIG_MODULE=OFF \
		&& \
	cmake --build . --target install

$(flac_build_path)/%/lib/libFLAC.a: \
	$(flac_src_path)/CMakeLists.txt \
	| $(flac_build_path)/%/

	cd $(flac_build_path)/$* && \
	emcmake cmake "$(abspath $(flac_src_path))" \
		-DCMAKE_INSTALL_PREFIX=$(abspath $(flac_build_path)/$*) \
		-DCMAKE_C_FLAGS="$(emcc_flags)" \
		-DCMAKE_MODULE_LINKER_FLAGS_INIT="$(emcc_flags)" \
		-DHAVE_GIT=OFF \
		-DBUILD_SHARED_LIBS=OFF \
		-DBUILD_CXXLIBS=OFF \
		-DBUILD_PROGRAMS=OFF \
		-DBUILD_EXAMPLES=OFF \
		-DBUILD_TESTING=OFF \
		-DBUILD_DOCS=OFF \
		-DINSTALL_MANPAGES=OFF \
		-DINSTALL_PKGCONFIG_MODULES=OFF \
		-DINSTALL_CMAKE_CONFIG_MODULE=OFF \
		-DWITH_OGG=OFF \
		-DWITH_ASM=OFF \
		-DWITH_AVX=OFF \
		-DWITH_FORTIFY_SOURCE=OFF \
		-DWITH_STACK_PROTECTOR=OFF \
		-DENABLE_MULTITHREADING=OFF \
		&& \
	cmake --build . --target install

$(wasm_path)/%/.native-key : FORCE | $(wasm_path)/%/
	@if [ "$$(cat "$@" 2>/dev/null)" != "$(native_key)" ]; then printf '%s\n' "$(native_key)" > "$@"; fi

$(wasm_path)/%.wasm : $(wasm_path)/%_full.wasm $(wasm_path)/minify_graph.json
	"$(WASM_METADCE)" --mvp-features --graph-file $(wasm_path)/minify_graph.json -o $@ $<

clean:
	node -e 'for (const path of process.argv.slice(1)) require("node:fs").rmSync(path, { recursive: true, force: true })' $(wasm_prod_path) $(wasm_dev_path) $(wasm_path)/build-codecs $(wasm_publish_path) dist
