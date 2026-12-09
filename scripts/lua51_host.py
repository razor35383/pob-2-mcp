"""Run a Lua script on Path of Building's own LuaJIT (runtime/lua51.dll).

Windows has no stock luajit.exe that parses current PoB sources (they use
compound assignment such as `x += 1`, a PoB patch to LuaJIT). PoB ships that
patched interpreter only as runtime/lua51.dll, so this shim hosts the DLL
through ctypes and behaves like `luajit script.lua args...`.

Usage (what the MCP server runs when POB_CMD points at this file):
    python lua51_host.py <script.lua> [args...]

The DLL is found from POB_LUA51 (a path to lua51.dll), else from the working
directory, which the bridge sets to the PoB checkout's src/ folder: ../runtime.
stdin/stdout are inherited, so the script talks to the parent process directly.
"""
import ctypes
import os
import sys

LUA_GLOBALSINDEX = -10002


def find_dll() -> str:
    explicit = os.environ.get("POB_LUA51")
    if explicit:
        return explicit
    candidate = os.path.join(os.getcwd(), os.pardir, "runtime", "lua51.dll")
    return os.path.abspath(candidate)


def main() -> int:
    if len(sys.argv) < 2:
        sys.stderr.write("usage: lua51_host.py <script.lua> [args...]\n")
        return 2

    dll_path = find_dll()
    if not os.path.isfile(dll_path):
        sys.stderr.write(f"lua51_host: lua51.dll not found at {dll_path} (set POB_LUA51)\n")
        return 2

    runtime = os.path.dirname(dll_path)
    # Native modules (lua-utf8, lcurl, zlib1 via ffi.load) resolve their own
    # dependencies through the normal search path, so put the runtime first.
    os.environ["PATH"] = runtime + os.pathsep + os.environ.get("PATH", "")
    os.add_dll_directory(runtime)

    lua = ctypes.CDLL(dll_path)
    lua.luaL_newstate.restype = ctypes.c_void_p
    lua.luaL_openlibs.argtypes = [ctypes.c_void_p]
    lua.lua_createtable.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int]
    lua.lua_pushstring.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
    lua.lua_rawseti.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int]
    lua.lua_setfield.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_char_p]
    lua.luaL_loadfile.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
    lua.luaL_loadfile.restype = ctypes.c_int
    lua.lua_pcall.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int]
    lua.lua_pcall.restype = ctypes.c_int
    lua.lua_tolstring.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p]
    lua.lua_tolstring.restype = ctypes.c_char_p

    L = lua.luaL_newstate()
    if not L:
        sys.stderr.write("lua51_host: luaL_newstate failed\n")
        return 1
    lua.luaL_openlibs(L)

    # Global `arg`, as luajit.exe sets it: arg[0] is the script.
    script, rest = sys.argv[1], sys.argv[2:]
    enc = sys.getfilesystemencoding()
    lua.lua_createtable(L, len(rest), 1)
    for i, value in enumerate([script] + rest):
        lua.lua_pushstring(L, value.encode(enc))
        lua.lua_rawseti(L, -2, i)
    lua.lua_setfield(L, LUA_GLOBALSINDEX, b"arg")

    status = lua.luaL_loadfile(L, script.encode(enc))
    if status == 0:
        status = lua.lua_pcall(L, 0, 0, 0)
    if status != 0:
        message = lua.lua_tolstring(L, -1, None)
        sys.stderr.write("lua51_host: " + (message.decode(enc, "replace") if message else "unknown error") + "\n")
        sys.stderr.flush()
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
