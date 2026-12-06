@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo [1/3] 检查环境...
where py >nul 2>nul || where python >nul 2>nul || (echo [错误] 未找到 Python，请安装 Python 3.9+ & pause & exit /b 1)
(set PY=py -3) 2>nul || (set PY=python)
%PY% -c "import sys; sys.exit(0 if sys.version_info >= (3,9) else 1)" || (echo [错误] Python 版本过低，需要 3.9+ & pause & exit /b 1)
set HAS_NODE=1
where node >nul 2>nul || set HAS_NODE=0
where npm >nul 2>nul || set HAS_NODE=0
if "%HAS_NODE%"=="0" if not exist frontend\dist\index.html goto no_node
echo [2/3] 安装前端依赖并打包 UI...
if "%HAS_NODE%"=="0" goto skip_frontend
cd frontend
call npm install --no-audit --no-fund
if not errorlevel 1 goto frontend_build
echo [警告] npm install 失败，自动切换国内镜像 registry.npmmirror.com 重试...
call npm install --no-audit --no-fund --registry=https://registry.npmmirror.com || goto npm_fail
:frontend_build
call npm run build || goto build_fail
cd ..
if not exist frontend\dist\index.html (echo [错误] 打包产物 frontend\dist\index.html 缺失 & pause & exit /b 1)
goto pip_step

:skip_frontend
echo [警告] 未找到 Node.js/npm，跳过前端打包，沿用现有 frontend\dist\

:pip_step
echo [3/3] 安装 Python 依赖...
cd python-backend
%PY% -m pip install -r requirements.txt
if not errorlevel 1 goto pip_done
echo [警告] pip install 失败，自动切换清华镜像 pypi.tuna.tsinghua.edu.cn 重试...
%PY% -m pip install -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple || (echo [错误] pip install 失败，已尝试官方源与清华镜像 & pause & exit /b 1)
:pip_done
cd ..
goto done

:npm_fail
cd ..
echo [错误] npm install 失败，已尝试官方源与国内镜像 registry.npmmirror.com
pause
exit /b 1

:build_fail
cd ..
echo [错误] 前端打包失败，请确认 Node.js 为 18+ 且依赖已装好
pause
exit /b 1

:no_node
echo [错误] 未找到 Node.js/npm，且 frontend\dist 不存在，请安装 Node.js 18+ 后重试
pause
exit /b 1

:done
echo 完成。请运行 start.bat 启动服务。
pause
