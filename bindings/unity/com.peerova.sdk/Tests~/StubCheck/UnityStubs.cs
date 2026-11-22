// Minimal stand-ins for the UnityEngine types the package uses. Compile-check only.
using System;
namespace UnityEngine
{
    public class Object { public static void Destroy(Object o) { } }
    public class Component : Object { public GameObject gameObject => null; public Transform transform => null; public T GetComponent<T>() where T : class => null; }
    public class Transform : Component { public Vector3 position; }
    public enum PrimitiveType { Sphere, Capsule, Cylinder, Cube, Plane, Quad }
    public class GameObject : Object { public Transform transform => null; public static GameObject CreatePrimitive(PrimitiveType t) => new GameObject(); }
    public struct Vector3
    {
        public float x, y, z;
        public Vector3(float x, float y, float z) { this.x = x; this.y = y; this.z = z; }
        public static Vector3 Lerp(Vector3 a, Vector3 b, float t) => new Vector3(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t);
    }
    public static class Time { public static float time; public static float deltaTime; }
    public static class Mathf
    {
        public static float Sin(float f) => (float)Math.Sin(f); public static float Cos(float f) => (float)Math.Cos(f);
        public static float Min(float a, float b) => Math.Min(a, b);
    }
    public class Behaviour : Component { public bool enabled = true; }
    public class MonoBehaviour : Behaviour { public static void DontDestroyOnLoad(Object o) { } }
    public static class Application { public static string persistentDataPath = System.IO.Path.GetTempPath(); }
    public static class Debug
    {
        public static void Log(object m) => Console.WriteLine(m);
        public static void LogWarning(object m) => Console.WriteLine("WARN " + m);
        public static void LogError(object m) => Console.WriteLine("ERROR " + m);
    }
    public static class GUIUtility { public static string systemCopyBuffer; }
    public struct Rect { public Rect(float x, float y, float w, float h) { } }
    public class GUILayoutOption { }
    public static class GUILayout
    {
        public static void BeginArea(Rect r) { } public static void EndArea() { }
        public static void BeginHorizontal(params GUILayoutOption[] o) { } public static void EndHorizontal() { }
        public static void Label(string s, params GUILayoutOption[] o) { }
        public static string TextField(string s, params GUILayoutOption[] o) => s;
        public static bool Button(string s, params GUILayoutOption[] o) => false;
        public static GUILayoutOption Width(float w) => null;
    }
    [AttributeUsage(AttributeTargets.Field)] public class HeaderAttribute : Attribute { public HeaderAttribute(string h) { } }
    [AttributeUsage(AttributeTargets.Field)] public class TooltipAttribute : Attribute { public TooltipAttribute(string t) { } }
    [AttributeUsage(AttributeTargets.Class)] public class AddComponentMenu : Attribute { public AddComponentMenu(string m) { } }
    [AttributeUsage(AttributeTargets.Class, AllowMultiple = true)] public class RequireComponent : Attribute { public RequireComponent(Type t) { } }
    // Unity has its own EventType/Event; keep them here to prove the package has no name clashes.
    public enum EventType { MouseDown }
    public class Event { }
}
namespace UnityEngine.Events
{
    public abstract class UnityEventBase { }
    public class UnityEvent<T0> : UnityEventBase
    {
        Action<T0> _a; public void AddListener(Action<T0> a) => _a += a; public void Invoke(T0 x) => _a?.Invoke(x);
    }
    public class UnityEvent<T0, T1, T2, T3> : UnityEventBase
    {
        Action<T0, T1, T2, T3> _a; public void AddListener(Action<T0, T1, T2, T3> a) => _a += a;
        public void Invoke(T0 a, T1 b, T2 c, T3 d) => _a?.Invoke(a, b, c, d);
    }
}
