;; Homebrew tools must be visible before asynchronous native compilation starts.
(when (eq system-type 'darwin)
  (let* ((brew-bin-dir
          (if (string-match "\\`\\(arm64\\|aarch64\\)" system-configuration)
              "/opt/homebrew/bin"
            "/usr/local/bin"))
         (manager-bin-dir
          (cond
           ((file-executable-p (concat brew-bin-dir "/brew")) brew-bin-dir)
           ((file-executable-p "/opt/local/bin/port") "/opt/local/bin"))))
    (when manager-bin-dir
      (setq exec-path (cons manager-bin-dir (delete manager-bin-dir exec-path)))
      (setenv "PATH"
              (concat manager-bin-dir path-separator (or (getenv "PATH") ""))))))
