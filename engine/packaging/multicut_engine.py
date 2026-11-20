"""The shared app's engine entry point (frozen by PyInstaller into resources/engine/multicut-engine).

Same server as `uvicorn setcut.app:create_app --factory`, with the app's --host and --port.
"""
import argparse
import multiprocessing


def trust_macos_certificates() -> None:
    """HTTPS for the first-run model downloads. The frozen Python's own certificate path points at the
    machine it was built on, so use the Mac's keychain (truststore), else certifi's bundle."""
    try:
        import truststore

        truststore.inject_into_ssl()
    except Exception:
        import os

        import certifi

        os.environ.setdefault("SSL_CERT_FILE", certifi.where())


def exit_with_the_app() -> None:
    """The app stops the engine when it quits; if the app is killed or crashes instead, the engine would
    keep the port and the projects. Watch the parent and leave with it."""
    import os
    import threading
    import time

    parent = os.getppid()

    def watch() -> None:
        while os.getppid() == parent:
            time.sleep(2)
        os._exit(0)

    threading.Thread(target=watch, name="multicut-parent-watch", daemon=True).start()


def main() -> None:
    multiprocessing.freeze_support()
    parser = argparse.ArgumentParser(prog="multicut-engine")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    trust_macos_certificates()
    exit_with_the_app()

    import uvicorn

    from setcut.app import create_app

    uvicorn.run(create_app(), host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    main()
