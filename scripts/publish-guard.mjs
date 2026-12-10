/**
 * 패키지의 prepublishOnly가 호출하는 가드. 로컬 `npm publish`를 막는다.
 *
 * 게시는 v* 태그 push로 실행되는 GitHub Actions(.github/workflows/release.yml)가 한다.
 * 그 워크플로는 `--ignore-scripts`로 게시하므로 이 가드를 거치지 않는다.
 * `npm publish --dry-run`은 tarball 내용을 확인하는 용도라 허용한다.
 */
if (process.env.npm_config_dry_run !== "true") {
  console.error(
    "로컬 npm publish는 허용하지 않습니다. 버전 태그(v*)를 push하면 GitHub Actions가 배포합니다. 절차는 루트 README의 '릴리스' 절에 있습니다.",
  );
  process.exit(1);
}
